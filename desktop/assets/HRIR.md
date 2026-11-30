# Browser impulse responses

`browser-hrir.pcm` contains the public-domain IRC Composite C R0195 measurements used by Firefox Web Audio. Chris Rogers derived this set by averaging IRCAM Listen measurements for WebKit. It contains 256 signed 16-bit samples at 44,100 Hz per direction. The table stores one ear. For a source directly to the right, the 90-degree row gives the near-ear response and the 270-degree row gives the far-ear response.

The import script checks the original file's SHA-256 digest and extracts only its sample data. To reproduce the asset, download the pinned source and run `python scripts/import_hrir.py <downloaded-file>` from `desktop`. [Firefox source and attribution](https://github.com/mozilla/gecko-dev/blob/5836a062726f715fda621338a17b51aff30d0a8c/dom/media/webaudio/blink/IRC_Composite_C_R0195-incl.cpp)
