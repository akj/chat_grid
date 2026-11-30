//! Shared bounded loading for grid-relative and authenticated proxied media.

mod http;
pub use http::{MediaClient, MediaError};

mod stream;
pub use stream::MediaStream;

mod assets;
pub(crate) use assets::AssetCache;
