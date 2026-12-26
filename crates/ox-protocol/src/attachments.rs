use base64::Engine;
use base64::engine::general_purpose::STANDARD;
use ox_harness::{ImageData, ImageType};
use serde::{Deserialize, Serialize};

/// The images of a prompt, each a PNG, JPEG, GIF or WebP file. On the wire each is its file in
/// base64, whose first bytes say which it is.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(try_from = "Vec<String>", into = "Vec<String>")]
pub struct Attachments(Vec<ImageData>);

impl Attachments {
    /// The most bytes the files have together.
    pub const LIMIT: usize = 10 << 20;
}

/// The format of the image file that starts with `bytes`, if an agent reads it.
#[must_use]
pub fn media_type(bytes: &[u8]) -> Option<ImageType> {
    match bytes {
        [0x89, b'P', b'N', b'G', b'\r', b'\n', 0x1a, b'\n', ..] => Some(ImageType::Png),
        [0xff, 0xd8, 0xff, ..] => Some(ImageType::Jpeg),
        [b'G', b'I', b'F', b'8', b'7' | b'9', b'a', ..] => Some(ImageType::Gif),
        [
            b'R',
            b'I',
            b'F',
            b'F',
            _,
            _,
            _,
            _,
            b'W',
            b'E',
            b'B',
            b'P',
            ..,
        ] => Some(ImageType::Webp),
        _ => None,
    }
}

impl TryFrom<Vec<String>> for Attachments {
    type Error = String;

    fn try_from(files: Vec<String>) -> Result<Self, Self::Error> {
        let mut size = 0;
        let mut images = Vec::new();
        for base64 in files {
            let bytes = STANDARD
                .decode(&base64)
                .map_err(|error| format!("an image is not base64: {error}"))?;
            size += bytes.len();
            let media_type = media_type(&bytes).ok_or("an image is not PNG, JPEG, GIF or WebP")?;
            images.push(ImageData { media_type, base64 });
        }
        if size > Self::LIMIT {
            return Err(format!("the images have more than {} bytes", Self::LIMIT));
        }
        Ok(Self(images))
    }
}

impl From<Attachments> for Vec<String> {
    fn from(attachments: Attachments) -> Self {
        let images = attachments.0.into_iter();
        images.map(|image| image.base64).collect()
    }
}

impl From<Attachments> for Vec<ImageData> {
    fn from(attachments: Attachments) -> Self {
        attachments.0
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn types(files: &[&[u8]]) -> Result<Vec<ImageType>, String> {
        let files: Vec<_> = files.iter().map(|file| STANDARD.encode(file)).collect();
        let images = Vec::<ImageData>::from(Attachments::try_from(files)?);
        Ok(images.iter().map(|image| image.media_type).collect())
    }

    #[test]
    fn a_files_first_bytes_say_its_format() {
        let files: [&[u8]; 5] = [
            b"\x89PNG\r\n\x1a\nrest",
            b"\xff\xd8\xff\xe0rest",
            b"GIF87arest",
            b"GIF89arest",
            b"RIFF\x04\0\0\0WEBPrest",
        ];
        assert_eq!(
            types(&files).unwrap(),
            [
                ImageType::Png,
                ImageType::Jpeg,
                ImageType::Gif,
                ImageType::Gif,
                ImageType::Webp
            ]
        );
        types(&[files[0], b"RIFF\x04\0\0\0WAVErest"]).unwrap_err();
        Attachments::try_from(vec!["/9j/ 4AAQ".to_owned()]).unwrap_err();
    }

    #[test]
    fn the_limit_is_for_the_files_together() {
        let mut most = vec![0; Attachments::LIMIT - 3];
        most[..3].copy_from_slice(b"\xff\xd8\xff");
        types(&[&most, b"\xff\xd8\xff"]).unwrap();
        types(&[&most, b"\xff\xd8\xff\xe0"]).unwrap_err();
    }
}
