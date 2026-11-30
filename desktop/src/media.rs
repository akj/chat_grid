//! Shared bounded loading for grid-relative and authenticated proxied media.

mod http;
pub use http::{MediaClient, MediaError};

pub(crate) mod decoder;
mod stream;
pub use stream::MediaStream;

mod assets;
pub(crate) use assets::AssetCache;

pub(crate) const MAX_STREAMS: usize = 8;

#[cfg(test)]
pub(crate) mod test_grid;

#[cfg(test)]
pub(crate) mod codec_fixtures;
