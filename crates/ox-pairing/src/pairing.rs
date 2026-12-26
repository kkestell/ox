use std::fmt::{self, Debug};
use std::fs::{self, OpenOptions};
use std::io::{self, Write};
use std::os::unix::fs::OpenOptionsExt;
use std::path::Path;
use std::sync::Arc;

use anyhow::{Context, Result, anyhow};
use base64::Engine;
use base64::prelude::{BASE64_STANDARD, BASE64_URL_SAFE_NO_PAD};
use graviola::hashing::hmac::Hmac;
use graviola::hashing::{Hash, Sha256};
use graviola::signing::ecdsa::{P256, SigningKey};
use rcgen::{CertificateParams, DnType, PKCS_ECDSA_P256_SHA256, PublicKeyData, SignatureAlgorithm};
use rustls::pki_types::{CertificateDer, PrivatePkcs8KeyDer};
use rustls::{ServerConfig, ServerConnection};
use serde::{Deserialize, Serialize};

use crate::host;

/// A certificate and a secret, made together and replaced together.
pub struct Pairing {
    secret: Vec<u8>,
    certificate: Vec<u8>,
    tls: Arc<ServerConfig>,
}

impl Debug for Pairing {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("Pairing").finish_non_exhaustive()
    }
}

/// A pairing as its file holds it, in base64: the secret, the certificate in DER and its private
/// key in PKCS #8.
#[derive(Serialize, Deserialize)]
struct Stored {
    secret: String,
    certificate: String,
    key: String,
}

impl Pairing {
    /// Reads the pairing at `path`, making one there if there is none.
    ///
    /// # Errors
    /// Returns an error if the file can't be read or written, or holds no pairing.
    pub fn open(path: &Path) -> Result<Self> {
        match fs::read(path) {
            Ok(file) => {
                Self::load(&file).with_context(|| format!("reading the pairing {}", path.display()))
            }
            Err(error) if error.kind() == io::ErrorKind::NotFound => Self::replace(path),
            Err(error) => {
                Err(error).with_context(|| format!("reading the pairing {}", path.display()))
            }
        }
    }

    /// Makes a new pairing at `path`, in place of any there. No device is paired with it yet.
    ///
    /// # Errors
    /// Returns an error if the pairing can't be made or written, which leaves the old one.
    pub fn replace(path: &Path) -> Result<Self> {
        let file = generate()?;
        let pairing = Self::load(&file)?;
        let pending = path.with_extension("new");
        write_private(&pending, &file)
            .and_then(|()| fs::rename(&pending, path))
            .with_context(|| format!("writing the pairing {}", path.display()))?;
        Ok(pairing)
    }

    fn load(file: &[u8]) -> Result<Self> {
        let stored: Stored = serde_json::from_slice(file)?;
        let certificate = BASE64_STANDARD.decode(stored.certificate)?;
        let key = BASE64_STANDARD.decode(stored.key)?;
        Ok(Self {
            secret: BASE64_STANDARD.decode(stored.secret)?,
            tls: Arc::new(tls(certificate.clone(), key)?),
            certificate,
        })
    }

    /// The text a device reads to pair, which sends it to `port` on this machine.
    ///
    /// # Errors
    /// Returns an error if this machine has no name on the local network.
    pub fn code(&self, port: u16) -> Result<String> {
        let fingerprint = Sha256::hash(&self.certificate);
        Ok(format!(
            "ox://{}:{port}?fingerprint={}&secret={}",
            host::name()?,
            BASE64_URL_SAFE_NO_PAD.encode(fingerprint),
            BASE64_URL_SAFE_NO_PAD.encode(&self.secret),
        ))
    }

    /// The server's side of a new TLS connection.
    pub(crate) fn connection(&self) -> Result<ServerConnection> {
        Ok(ServerConnection::new(Arc::clone(&self.tls))?)
    }

    /// Checks the `proof` a device sent on `connection`. Returns `oxd`'s own, or nothing if the
    /// device doesn't hold the secret.
    pub(crate) fn answer(
        &self,
        connection: &ServerConnection,
        proof: &[u8],
    ) -> Result<Option<Vec<u8>>> {
        let expected = self.mac(connection, b"EXPERIMENTAL-ox-device")?;
        if expected.verify(proof).is_err() {
            return Ok(None);
        }
        let own = self.mac(connection, b"EXPERIMENTAL-ox-daemon")?;
        Ok(Some(own.finish().as_ref().to_vec()))
    }

    /// A MAC, keyed with the secret, of what `connection` exports under `label`. That differs on
    /// every connection and only its two ends know it, so a proof passes on no other connection,
    /// such as one to an impostor with a forged certificate.
    fn mac(&self, connection: &ServerConnection, label: &[u8]) -> Result<Hmac<Sha256>> {
        let material = connection.export_keying_material([0; 32], label, None)?;
        let mut mac = Hmac::new(&self.secret);
        mac.update(material);
        Ok(mac)
    }
}

/// How `oxd` serves devices: TLS 1.3 on a key exchange that stays secret if either elliptic curves
/// or ML-KEM hold.
fn tls(certificate: Vec<u8>, key: Vec<u8>) -> Result<ServerConfig> {
    let mut provider = rustls_graviola::default_provider();
    provider.kx_groups = vec![rustls_graviola::kx::X25519MLKEM768];
    Ok(ServerConfig::builder_with_provider(Arc::new(provider))
        .with_protocol_versions(&[&rustls::version::TLS13])?
        .with_no_client_auth()
        .with_single_cert(
            vec![CertificateDer::from(certificate)],
            PrivatePkcs8KeyDer::from(key).into(),
        )?)
}

/// The file of a pairing with a new secret and a new self-signed certificate.
fn generate() -> Result<Vec<u8>> {
    let mut secret = [0; 32];
    graviola::random::fill(&mut secret).map_err(crypto)?;
    let signer = Signer::generate()?;
    // A device trusts the certificate by its fingerprint alone, so its name and dates say nothing.
    let mut params = CertificateParams::default();
    params.serial_number = Some(1.into());
    params.distinguished_name.push(DnType::CommonName, "oxd");
    let certificate = params.self_signed(&signer)?;
    let mut key = [0; 256];
    let key = signer.key.to_pkcs8_der(&mut key).map_err(crypto)?;
    let [secret, certificate, key] =
        [&secret, &**certificate.der(), key].map(|bytes| BASE64_STANDARD.encode(bytes));
    Ok(serde_json::to_vec(&Stored {
        secret,
        certificate,
        key,
    })?)
}

fn crypto(error: graviola::Error) -> anyhow::Error {
    anyhow!("graviola: {error:?}")
}

/// A new key that signs its own certificate.
struct Signer {
    key: SigningKey<P256>,
    public: [u8; 65],
}

impl Signer {
    fn generate() -> Result<Self> {
        let key = SigningKey::<P256>::generate().map_err(crypto)?;
        let public = key.private_key.public_key_uncompressed();
        Ok(Self { key, public })
    }
}

impl PublicKeyData for Signer {
    fn der_bytes(&self) -> &[u8] {
        &self.public
    }

    fn algorithm(&self) -> &'static SignatureAlgorithm {
        &PKCS_ECDSA_P256_SHA256
    }
}

impl rcgen::SigningKey for Signer {
    fn sign(&self, msg: &[u8]) -> Result<Vec<u8>, rcgen::Error> {
        let mut signature = [0; 128];
        self.key
            .sign_asn1::<Sha256>(&[msg], &mut signature)
            .map(<[u8]>::to_vec)
            .map_err(|_unsigned| rcgen::Error::RemoteKeyError)
    }
}

/// Writes `file` at `path`, readable by the user alone.
fn write_private(path: &Path, file: &[u8]) -> io::Result<()> {
    let mut options = OpenOptions::new();
    options.write(true).create(true).truncate(true).mode(0o600);
    options.open(path)?.write_all(file)
}
