# Changelog

All notable changes to this package. Versions follow [semantic versioning](https://semver.org).

## 0.1.0 (2026-12-11)

- JavaScript port of targa-qr 0.1.0: `scan`, `scanWith`, `scanLuma`, and
  `scanImageData` for RGBA pixels. Decodes with zxing-cpp through zxing-wasm;
  PNG, JPEG and GIF readers built in, WebP where the platform decodes it.
