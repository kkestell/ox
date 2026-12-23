//! Exercise the port for paired devices with a TLS client of the test's own.

use std::fs;
use std::io::{BufReader, Read, Write};
use std::net::TcpStream;
use std::os::unix::fs::PermissionsExt;
use std::sync::Arc;

use base64::Engine;
use base64::prelude::{BASE64_STANDARD, BASE64_URL_SAFE_NO_PAD};
use graviola::hashing::hmac::Hmac;
use graviola::hashing::{Hash, Sha256};
use rustix::process::Signal;
use rustls::client::danger::{HandshakeSignatureValid, ServerCertVerified, ServerCertVerifier};
use rustls::crypto::{CryptoProvider, SupportedKxGroup, verify_tls13_signature};
use rustls::pki_types::{CertificateDer, ServerName, UnixTime};
use rustls::{ClientConfig, ClientConnection, DigitallySignedStruct, SignatureScheme, StreamOwned};
use serde_json::{Value, json};
use ur_protocol::{
    Hello, HelloReply, PROTOCOL, Paths, Request, RequestBody, Response, ResponseBody, read_message,
    write_message,
};

mod common;
use common::{Client, Daemon, HANG, request, roots};

/// What a device reads from a pairing code.
#[derive(Clone, Debug, PartialEq)]
struct Code {
    port: u16,
    fingerprint: Vec<u8>,
    secret: Vec<u8>,
}

impl Code {
    fn read(code: &str) -> Self {
        let (address, query) = code.strip_prefix("ur://").unwrap().split_once('?').unwrap();
        let (host, port) = address.split_once(':').unwrap();
        assert!(host.strip_suffix(".local").is_some(), "{host}");
        let value = |name: &str| {
            let mut pairs = query.split('&').filter_map(|pair| pair.split_once('='));
            let (_, text) = pairs.find(|(key, _)| *key == name).unwrap();
            BASE64_URL_SAFE_NO_PAD.decode(text).unwrap()
        };
        Self {
            port: port.parse().unwrap(),
            fingerprint: value("fingerprint"),
            secret: value("secret"),
        }
    }

    fn of(reply: ResponseBody) -> Self {
        let ResponseBody::Pairing { code: Some(code) } = reply else {
            panic!("no code: {reply:?}")
        };
        Self::read(&code)
    }

    fn shown(paths: &Paths) -> Self {
        Self::of(request(paths, RequestBody::ReadPairing))
    }
}

/// Accepts only the certificate with a code's fingerprint.
#[derive(Debug)]
struct Pinned(Vec<u8>, CryptoProvider);

impl ServerCertVerifier for Pinned {
    fn verify_server_cert(
        &self,
        end_entity: &CertificateDer<'_>,
        _intermediates: &[CertificateDer<'_>],
        _name: &ServerName<'_>,
        _ocsp: &[u8],
        _now: UnixTime,
    ) -> Result<ServerCertVerified, rustls::Error> {
        assert_eq!(Sha256::hash(end_entity).as_ref(), self.0);
        Ok(ServerCertVerified::assertion())
    }

    fn verify_tls12_signature(
        &self,
        _message: &[u8],
        _certificate: &CertificateDer<'_>,
        _signature: &DigitallySignedStruct,
    ) -> Result<HandshakeSignatureValid, rustls::Error> {
        unreachable!("the client offers TLS 1.3 alone")
    }

    fn verify_tls13_signature(
        &self,
        message: &[u8],
        cert: &CertificateDer<'_>,
        dss: &DigitallySignedStruct,
    ) -> Result<HandshakeSignatureValid, rustls::Error> {
        let algorithms = &self.1.signature_verification_algorithms;
        verify_tls13_signature(message, cert, dss, algorithms)
    }

    fn supported_verify_schemes(&self) -> Vec<SignatureScheme> {
        (self.1.signature_verification_algorithms).supported_schemes()
    }
}

type Tls = StreamOwned<ClientConnection, TcpStream>;

/// A connection to the port in `code` that offers `group` as its only key exchange.
fn dial(code: &Code, group: &'static dyn SupportedKxGroup) -> Tls {
    let mut provider = rustls_graviola::default_provider();
    provider.kx_groups = vec![group];
    let config = ClientConfig::builder_with_provider(Arc::new(provider.clone()))
        .with_protocol_versions(&[&rustls::version::TLS13])
        .unwrap()
        .dangerous()
        .with_custom_certificate_verifier(Arc::new(Pinned(code.fingerprint.clone(), provider)))
        .with_no_client_auth();
    let stream = TcpStream::connect(("127.0.0.1", code.port)).unwrap();
    stream.set_read_timeout(Some(HANG)).unwrap();
    let tls = ClientConnection::new(Arc::new(config), "urd".try_into().unwrap()).unwrap();
    StreamOwned::new(tls, stream)
}

fn proof(tls: &Tls, secret: &[u8], label: &str) -> String {
    let material = tls
        .conn
        .export_keying_material([0; 32], label.as_bytes(), None)
        .unwrap();
    let mut mac = Hmac::<Sha256>::new(secret);
    mac.update(material);
    BASE64_STANDARD.encode(mac.finish())
}

/// A connection that has sent the proof `code` gives it, and urd's answer.
fn prove(code: &Code) -> (BufReader<Tls>, Value) {
    let mut tls = dial(code, rustls_graviola::kx::X25519MLKEM768);
    while tls.conn.is_handshaking() {
        tls.conn.complete_io(&mut tls.sock).unwrap();
    }
    let own = proof(&tls, &code.secret, "EXPERIMENTAL-ur-device");
    write_message(&mut tls, &json!({ "proof": own })).unwrap();
    let mut reader = BufReader::new(tls);
    let answer = read_message(&mut reader).unwrap().unwrap();
    (reader, answer)
}

/// A paired device that has shaken hands as a client.
struct Device(BufReader<Tls>);

impl Device {
    fn new(code: &Code) -> Self {
        let (mut reader, answer) = prove(code);
        let theirs = proof(reader.get_ref(), &code.secret, "EXPERIMENTAL-ur-daemon");
        assert_eq!(answer, json!({ "proof": theirs }));
        let hello = Hello {
            protocol: PROTOCOL,
            name: "device".into(),
            build: "test".into(),
            pid: 1,
        };
        write_message(reader.get_mut(), &hello).unwrap();
        let welcome = read_message(&mut reader).unwrap();
        assert!(matches!(welcome, Some(HelloReply::Welcome(_))));
        Self(reader)
    }

    fn request(&mut self, body: RequestBody) -> ResponseBody {
        write_message(self.0.get_mut(), &Request { id: 1, body }).unwrap();
        let response: Response = read_message(&mut self.0).unwrap().unwrap();
        response.body
    }
}

#[test]
fn a_paired_device_is_a_client_until_unpaired() {
    let (_dir, paths) = roots();
    let args = ["--remote-port", "0"];
    let mut daemon = Daemon::start_with(&paths, &args);
    let _local = daemon.connect(&paths);
    let code = Code::shown(&paths);
    let mode = fs::metadata(paths.pairing()).unwrap().permissions().mode();
    assert_eq!(mode & 0o777, 0o600);

    let mut device = Device::new(&code);
    let ResponseBody::Clients { clients } = device.request(RequestBody::ListClients) else {
        panic!("expected clients")
    };
    let names: Vec<_> = clients.iter().map(|client| client.name.as_str()).collect();
    assert_eq!(names, ["a", "device"]);
    // Longer than a TLS record, both ways.
    let harness = "x".repeat(100_000);
    let ResponseBody::Error { message } = device.request(RequestBody::ListModels {
        harness: harness.clone(),
    }) else {
        panic!("expected a refusal")
    };
    assert!(message.contains(&harness));
    for body in [RequestBody::ReadPairing, RequestBody::UnpairDevices] {
        assert!(matches!(device.request(body), ResponseBody::Error { .. }));
    }

    // The pairing outlasts urd.
    daemon.signal(Signal::TERM);
    daemon.wait();
    let mut daemon = Daemon::start_with(&paths, &args);
    daemon.connect(&paths);
    let again = Code::shown(&paths);
    assert_eq!(
        (&again.fingerprint, &again.secret),
        (&code.fingerprint, &code.secret)
    );
    let mut device = Device::new(&again);

    // A client on this machine stays connected as devices are unpaired.
    let mut local = Client::new(&paths);
    local.send(1, RequestBody::UnpairDevices);
    let new = Code::of(local.reply(1));
    assert_eq!(new, Code::shown(&paths));
    assert_ne!(new.secret, code.secret);
    assert_ne!(new.fingerprint, code.fingerprint);
    // Hung up on, with or without a goodbye.
    assert!(matches!(device.0.read(&mut [0]), Ok(0) | Err(_)));
    let old = Code {
        secret: code.secret,
        ..new.clone()
    };
    let (_, answer) = prove(&old);
    assert_eq!(answer, json!({"error":"not paired"}));
    Device::new(&new);
}

#[test]
fn a_device_needs_a_post_quantum_key_exchange() {
    let (_dir, paths) = roots();
    let mut daemon = Daemon::start_with(&paths, &["--remote-port", "0"]);
    daemon.connect(&paths);
    let mut tls = dial(&Code::shown(&paths), &rustls_graviola::kx::X25519);
    tls.write_all(b"{}\n").unwrap_err();
}

#[test]
fn urd_has_no_port_for_devices_unless_given_one() {
    let (_dir, paths) = roots();
    let mut daemon = Daemon::start(&paths);
    daemon.connect(&paths);
    let read = request(&paths, RequestBody::ReadPairing);
    assert_eq!(read, ResponseBody::Pairing { code: None });
    let unpair = request(&paths, RequestBody::UnpairDevices);
    assert!(matches!(unpair, ResponseBody::Error { .. }));
    assert!(!paths.pairing().exists());
}
