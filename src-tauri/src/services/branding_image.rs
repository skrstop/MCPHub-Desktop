//! 上游 #1840 `brandingImage.ts`（199 行）的 Rust 复刻：MIME sniff / 尺寸 /
//! 大小上限校验纯函数，不转码不缩放。

use sha2::{Digest, Sha256};
use std::io::Read;

use crate::models::branding::BrandingAssetKind;

pub struct BrandingLimits {
    pub max_bytes: usize,
    pub min_dimension: u32,
    pub max_dimension: u32,
}

/// 上游 BRANDING_LIMITS：logo 512KB / 16–1024px 仅 PNG；favicon 256KB /
/// 16–512px PNG 或 ICO。
pub fn limits(kind: BrandingAssetKind) -> BrandingLimits {
    match kind {
        BrandingAssetKind::Logo => BrandingLimits {
            max_bytes: 512 * 1024,
            min_dimension: 16,
            max_dimension: 1024,
        },
        BrandingAssetKind::Favicon => BrandingLimits {
            max_bytes: 256 * 1024,
            min_dimension: 16,
            max_dimension: 512,
        },
    }
}

/// 校验失败 → 类型化错误（命令层 400 语义）。
#[derive(Debug, thiserror::Error)]
#[error("{0}")]
pub struct BrandingImageValidationError(pub String);

const PNG_SIGNATURE: [u8; 8] = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

fn is_png(buf: &[u8]) -> bool {
    buf.len() >= 24 && buf[..8] == PNG_SIGNATURE
}

fn is_ico(buf: &[u8]) -> bool {
    buf.len() >= 22
        && u16::from_le_bytes([buf[0], buf[1]]) == 0
        && u16::from_le_bytes([buf[2], buf[3]]) == 1
}

fn read_u32be(buf: &[u8], off: usize) -> u32 {
    u32::from_be_bytes([buf[off], buf[off + 1], buf[off + 2], buf[off + 3]])
}

fn read_u16le(buf: &[u8], off: usize) -> u16 {
    u16::from_le_bytes([buf[off], buf[off + 1]])
}

fn crc32(data: &[u8]) -> u32 {
    let table: [u32; 256] = {
        let mut t = [0u32; 256];
        for (value, slot) in t.iter_mut().enumerate() {
            let mut crc = value as u32;
            for _ in 0..8 {
                crc = if crc & 1 != 0 { (crc >> 1) ^ 0xedb8_8320 } else { crc >> 1 };
            }
            *slot = crc;
        }
        t
    };
    let mut crc: u32 = 0xffff_ffff;
    for &byte in data {
        crc = table[((crc ^ byte as u32) & 0xff) as usize] ^ (crc >> 8);
    }
    crc ^ 0xffff_ffff
}

/// #1874 parity：PNG 全 chunk 走查校验（CRC/IHDR 合法性/IDAT inflate 尺寸/
/// 解压炸弹防护）。`kind` 传入时在 IHDR 处即做 per-kind 尺寸校验。
fn parse_png_dimensions(
    buf: &[u8],
    kind: Option<BrandingAssetKind>,
) -> Result<(u32, u32), BrandingImageValidationError> {
    const INVALID: &str = "Invalid PNG file: malformed image";
    let invalid = || Err(BrandingImageValidationError(INVALID.into()));
    if buf.len() < 8 {
        return invalid();
    }
    let mut offset = 8usize;
    let mut width = 0u32;
    let mut height = 0u32;
    let mut depth = 0u8;
    let mut color: i32 = -1;
    let mut interlace = 0u8;
    let mut palette = false;
    let mut idat = false;
    let mut ended_idat = false;
    let mut end = false;
    let mut chunks: Vec<&[u8]> = Vec::new();
    while offset < buf.len() {
        if offset + 12 > buf.len() {
            return invalid();
        }
        let length = read_u32be(buf, offset) as usize;
        let next = offset + 12 + length;
        if next > buf.len() {
            return invalid();
        }
        let type_bytes = &buf[offset + 4..offset + 8];
        let type_ok = type_bytes.iter().all(|b| b.is_ascii_alphabetic());
        // 第 3 字节 bit5（reserved）必须为 0
        if !type_ok || (buf[offset + 6] & 32) != 0 {
            return invalid();
        }
        if crc32(&buf[offset + 4..next - 4]) != read_u32be(buf, next - 4) {
            return invalid();
        }
        let data = &buf[offset + 8..next - 4];
        let ctype = &buf[offset + 4..offset + 8];
        if offset == 8 && ctype != b"IHDR" {
            return invalid();
        }
        if ctype == b"IHDR" {
            if offset != 8 || length != 13 {
                return invalid();
            }
            width = read_u32be(data, 0);
            height = read_u32be(data, 4);
            depth = data[8];
            color = data[9] as i32;
            interlace = data[12];
            let depths: [(&i32, &[u8]); 5] = [
                (&0, &[1, 2, 4, 8, 16][..]),
                (&2, &[8, 16][..]),
                (&3, &[1, 2, 4, 8][..]),
                (&4, &[8, 16][..]),
                (&6, &[8, 16][..]),
            ];
            let depth_ok = depths
                .iter()
                .find(|(c, _)| *c == &color)
                .map(|(_, allowed)| allowed.contains(&depth))
                .unwrap_or(false);
            if width == 0
                || height == 0
                || !depth_ok
                || data[10] != 0
                || data[11] != 0
                || interlace > 1
            {
                return invalid();
            }
            if let Some(k) = kind {
                validate_dimensions(k, width, height)?;
            }
        } else if ctype == b"PLTE" {
            if palette
                || idat
                || color == 0
                || color == 4
                || length == 0
                || length % 3 != 0
                || length > 768
                || (color == 3 && length / 3 > (1u32 << depth) as usize)
            {
                return invalid();
            }
            palette = true;
        } else if ctype == b"IDAT" {
            if ended_idat || (color == 3 && !palette) {
                return invalid();
            }
            idat = true;
            chunks.push(data);
        } else if ctype == b"IEND" {
            if !idat || length != 0 || next != buf.len() {
                return invalid();
            }
            end = true;
        } else {
            // 未知 chunk：第 1 字节 bit5（ancillary）必须为 1
            if (buf[offset + 4] & 32) == 0 {
                return invalid();
            }
            if idat {
                ended_idat = true;
            }
        }
        offset = next;
    }
    if !end {
        return invalid();
    }
    let channels: i32 = match color {
        0 => 1,
        2 => 3,
        3 => 1,
        4 => 2,
        6 => 4,
        _ => return invalid(),
    };
    let passes: [(u32, u32, u32, u32); 7] = [
        (0, 0, 8, 8),
        (4, 0, 8, 8),
        (0, 4, 4, 8),
        (2, 0, 4, 4),
        (0, 2, 2, 4),
        (1, 0, 2, 2),
        (0, 1, 1, 2),
    ];
    let passes: &[(u32, u32, u32, u32)] = if interlace != 0 {
        &passes
    } else {
        &[(0, 0, 1, 1)]
    };
    // rows: (每行字节数, 行数)；expected = inflate 后总字节数（解压炸弹上限）
    let mut rows: Vec<(usize, usize)> = Vec::new();
    let mut expected = 0usize;
    for &(x, y, dx, dy) in passes {
        let w = width.saturating_sub(x).div_ceil(dx);
        let h = height.saturating_sub(y).div_ceil(dy);
        if w == 0 || h == 0 {
            continue;
        }
        let row = (w as usize * channels as usize * depth as usize).div_ceil(8) + 1;
        rows.push((row, h as usize));
        expected += row * h as usize;
    }
    // inflate 上限 expected：超出即解压炸弹 → 拒绝
    let mut decoder = flate2::read::ZlibDecoder::new(std::io::Cursor::new(chunks.concat()));
    let mut result = Vec::with_capacity(expected);
    std::io::Read::take(&mut decoder, expected as u64)
        .read_to_end(&mut result)
        .map_err(|_| BrandingImageValidationError(INVALID.into()))?;
    if result.len() != expected {
        return invalid();
    }
    let mut pos = 0usize;
    for &(row, count) in &rows {
        for _ in 0..count {
            if result[pos] > 4 {
                return invalid();
            }
            pos += row;
        }
    }
    Ok((width, height))
}

/// #1874 parity：ICO 内嵌 DIB（BITMAPINFOHEADER 族）结构校验——声明尺寸一致、
/// bpp/压缩合法、分块尺寸与声明一致（防解压炸弹/越界读）。
fn validate_dib(
    data: &[u8],
    width: u32,
    height: u32,
) -> Result<(), BrandingImageValidationError> {
    const INVALID: &str = "Invalid ICO file: malformed bitmap";
    let invalid = || Err(BrandingImageValidationError(INVALID.into()));
    if data.len() < 40 {
        return invalid();
    }
    let header = u32::from_le_bytes([data[0], data[1], data[2], data[3]]);
    let read_i32le = |off: usize| i32::from_le_bytes([data[off], data[off + 1], data[off + 2], data[off + 3]]);
    if ![40u32, 52, 56, 108, 124].contains(&header)
        || (data.len() as u32) < header
        || read_i32le(4) != width as i32
        || read_i32le(8) != (height as i32) * 2
        || u16::from_le_bytes([data[12], data[13]]) != 1
    {
        return invalid();
    }
    let bpp = u16::from_le_bytes([data[14], data[15]]);
    let compression = u32::from_le_bytes([data[16], data[17], data[18], data[19]]);
    if ![1u16, 4, 8, 16, 24, 32].contains(&bpp)
        || (compression != 0 && !(compression == 3 && (bpp == 16 || bpp == 32)))
    {
        return invalid();
    }
    let colors = u32::from_le_bytes([data[32], data[33], data[34], data[35]]);
    if bpp <= 8 && colors > 1u32 << bpp {
        return invalid();
    }
    let palette = if bpp <= 8 {
        (if colors == 0 { 1u32 << bpp } else { colors }) * 4
    } else {
        colors * 4
    };
    let masks: u32 = if compression == 3 && header == 40 { 12 } else { 0 };
    let xor = (width as u64 * bpp as u64).div_ceil(32) * 4 * height as u64;
    let and = (width as u64).div_ceil(32) * 4 * height as u64;
    let minimum = header as u64 + masks as u64 + palette as u64 + xor;
    if (data.len() as u64) < minimum
        || (bpp != 32 && (data.len() as u64) < minimum + and)
        || (bpp == 32 && (data.len() as u64) != minimum && (data.len() as u64) < minimum + and)
    {
        return invalid();
    }
    Ok(())
}

fn parse_ico_dimensions(
    buf: &[u8],
    kind: BrandingAssetKind,
) -> Result<(u32, u32), BrandingImageValidationError> {
    let count = read_u16le(buf, 4) as usize;
    if count == 0 {
        return Err(BrandingImageValidationError(
            "Invalid ICO file: contains no icon entries".into(),
        ));
    }
    let directory_end = 6 + count * 16;
    if directory_end > buf.len() {
        return Err(BrandingImageValidationError(
            "Invalid ICO file: icon directory is truncated".into(),
        ));
    }
    let mut max_w = 0u32;
    let mut max_h = 0u32;
    // #1874：解压炸弹防护——累计工作量（entry 字节 ≤ 4×文件大小）与像素总量
    // （≤ 16M）；同 (offset,len) entry 去重；声明尺寸与实际解析尺寸必须一致。
    let mut validated: std::collections::HashMap<(usize, usize), (u32, u32)> =
        std::collections::HashMap::new();
    let mut work = 0usize;
    let mut pixels = 0u64;
    for i in 0..count {
        let off = 6 + i * 16;
        let raw_w = buf[off] as u32;
        let raw_h = buf[off + 1] as u32;
        // ICO 目录字段为小端（上游 readUInt32LE 语义）。
        let bytes_in_res = u32::from_le_bytes([
            buf[off + 8],
            buf[off + 9],
            buf[off + 10],
            buf[off + 11],
        ]) as usize;
        let image_offset = u32::from_le_bytes([
            buf[off + 12],
            buf[off + 13],
            buf[off + 14],
            buf[off + 15],
        ]) as usize;
        if bytes_in_res == 0 || image_offset < directory_end || image_offset + bytes_in_res > buf.len() {
            return Err(BrandingImageValidationError(
                "Invalid ICO file: icon entry data is out of bounds".into(),
            ));
        }
        let width = if raw_w == 0 { 256 } else { raw_w };
        let height = if raw_h == 0 { 256 } else { raw_h };
        let entry = &buf[image_offset..image_offset + bytes_in_res];
        let key = (image_offset, bytes_in_res);
        let dims = match validated.get(&key) {
            Some(d) => *d,
            None => {
                work += bytes_in_res;
                if work > buf.len() * 4 {
                    return Err(BrandingImageValidationError(
                        "Invalid ICO file: excessive image data".into(),
                    ));
                }
                pixels += width as u64 * height as u64;
                if pixels > 16 * 1024 * 1024 {
                    return Err(BrandingImageValidationError(
                        "Invalid ICO file: excessive image data".into(),
                    ));
                }
                let d = if is_png(entry) {
                    let (pw, ph) = parse_png_dimensions(entry, None)?;
                    if read_u32be(entry, 16) != width || read_u32be(entry, 20) != height {
                        return Err(BrandingImageValidationError(
                            "Invalid ICO file: inconsistent dimensions".into(),
                        ));
                    }
                    (pw, ph)
                } else {
                    validate_dib(entry, width, height)?;
                    (width, height)
                };
                validated.insert(key, d);
                d
            }
        };
        if dims.0 != width || dims.1 != height {
            return Err(BrandingImageValidationError(
                "Invalid ICO file: inconsistent dimensions".into(),
            ));
        }
        max_w = max_w.max(dims.0);
        max_h = max_h.max(dims.1);
    }
    if max_w == 0 || max_h == 0 {
        return Err(BrandingImageValidationError(
            "Invalid ICO file: unable to determine icon dimensions".into(),
        ));
    }
    let _ = kind;
    Ok((max_w, max_h))
}

fn validate_dimensions(
    kind: BrandingAssetKind,
    width: u32,
    height: u32,
) -> Result<(), BrandingImageValidationError> {
    let l = limits(kind);
    if width < l.min_dimension
        || height < l.min_dimension
        || width > l.max_dimension
        || height > l.max_dimension
    {
        let name = if kind == BrandingAssetKind::Logo { "Logo" } else { "Favicon" };
        return Err(BrandingImageValidationError(format!(
            "{name} dimensions must be between {0}x{0} and {1}x{1} pixels (received {width}x{height})",
            l.min_dimension, l.max_dimension
        )));
    }
    Ok(())
}

pub struct ValidatedBrandingImage {
    pub mime_type: &'static str,
    pub sha256: String,
    pub size_bytes: usize,
    pub width: u32,
    pub height: u32,
}

/// 校验上传的品牌图片字节（不转码不缩放）。
pub fn validate_branding_image(
    kind: BrandingAssetKind,
    buf: &[u8],
) -> Result<ValidatedBrandingImage, BrandingImageValidationError> {
    if buf.is_empty() {
        return Err(BrandingImageValidationError(
            "Uploaded image file is empty".into(),
        ));
    }
    let l = limits(kind);
    if buf.len() > l.max_bytes {
        let max_kb = l.max_bytes / 1024;
        let name = if kind == BrandingAssetKind::Logo { "Logo" } else { "Favicon" };
        return Err(BrandingImageValidationError(format!(
            "{name} file size exceeds the {max_kb} KB limit"
        )));
    }
    let (mime, (width, height)) = if is_png(buf) {
        ("image/png", parse_png_dimensions(buf, Some(kind))?)
    } else if kind == BrandingAssetKind::Favicon && is_ico(buf) {
        ("image/x-icon", parse_ico_dimensions(buf, kind)?)
    } else {
        let expected = if kind == BrandingAssetKind::Logo { "PNG" } else { "PNG or ICO" };
        return Err(BrandingImageValidationError(format!(
            "Unsupported {kind} format. Only {expected} images are allowed",
            kind = kind.as_str()
        )));
    };
    validate_dimensions(kind, width, height)?;
    let mut h = Sha256::new();
    h.update(buf);
    let sha256 = h
        .finalize()
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect::<String>();
    Ok(ValidatedBrandingImage {
        mime_type: mime,
        sha256,
        size_bytes: buf.len(),
        width,
        height,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write as _;

    /// 构造合法最小 PNG（RGBA/8bit）：IHDR + IDAT(zlib 全 0 滤波行) + IEND，CRC 全对。
    fn png(w: u32, h: u32) -> Vec<u8> {
        push_png(w, h, true)
    }

    /// `valid_idat=false` 时 IDAT 解压尺寸与声明不符（恶意向量）。
    fn push_png(w: u32, h: u32, valid_idat: bool) -> Vec<u8> {
        let mut v = vec![0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
        let mut ihdr = Vec::new();
        ihdr.extend_from_slice(&w.to_be_bytes());
        ihdr.extend_from_slice(&h.to_be_bytes());
        ihdr.extend_from_slice(&[8, 6, 0, 0, 0]); // depth 8 / RGBA / deflate / adaptive / no interlace
        push_chunk(&mut v, b"IHDR", &ihdr);
        let row = (w as usize * 4) + 1;
        let mut raw = vec![0u8; row * h as usize];
        if !valid_idat {
            raw.truncate(row * h as usize / 2); // 解压尺寸不足
        }
        let mut enc = flate2::write::ZlibEncoder::new(Vec::new(), flate2::Compression::default());
        enc.write_all(&raw).unwrap();
        let idat = enc.finish().unwrap();
        push_chunk(&mut v, b"IDAT", &idat);
        push_chunk(&mut v, b"IEND", &[]);
        v
    }

    fn push_chunk(v: &mut Vec<u8>, ctype: &[u8; 4], data: &[u8]) {
        v.extend_from_slice(&(data.len() as u32).to_be_bytes());
        let mut body = Vec::with_capacity(4 + data.len());
        body.extend_from_slice(ctype);
        body.extend_from_slice(data);
        v.extend_from_slice(&body);
        v.extend_from_slice(&crc32(&body).to_be_bytes());
    }

    /// 构造合法最小 ICO：单 DIB entry（BITMAPINFOHEADER 40 + XOR 全 0，bpp 32）。
    fn ico(w: u32, h: u32) -> Vec<u8> {
        let mut dib = Vec::new();
        dib.extend_from_slice(&40u32.to_le_bytes()); // header size
        dib.extend_from_slice(&(w as i32).to_le_bytes());
        dib.extend_from_slice(&((h as i32) * 2).to_le_bytes()); // XOR+AND 高度语义
        dib.extend_from_slice(&1u16.to_le_bytes()); // planes
        dib.extend_from_slice(&32u16.to_le_bytes()); // bpp
        dib.extend_from_slice(&0u32.to_le_bytes()); // compression BI_RGB
        dib.extend_from_slice(&0u32.to_le_bytes()); // image size
        dib.extend_from_slice(&0u32.to_le_bytes()); // x ppm
        dib.extend_from_slice(&0u32.to_le_bytes()); // y ppm
        dib.extend_from_slice(&0u32.to_le_bytes()); // colors used
        dib.extend_from_slice(&0u32.to_le_bytes()); // important
        let xor = (w as usize * 4) * h as usize; // bpp 32 → ceil(w*32/32)*4*h
        dib.extend_from_slice(&vec![0u8; xor]);
        let mut v = vec![0u8, 0, 1, 0, 1, 0];
        v.extend_from_slice(&[w.min(255) as u8, h.min(255) as u8, 0, 0]);
        v.extend_from_slice(&1u16.to_le_bytes());
        v.extend_from_slice(&32u16.to_le_bytes());
        v.extend_from_slice(&(dib.len() as u32).to_le_bytes());
        v.extend_from_slice(&22u32.to_le_bytes());
        v.extend_from_slice(&dib);
        v
    }

    #[test]
    fn accepts_valid_png_logo() {
        let v = validate_branding_image(BrandingAssetKind::Logo, &png(64, 64)).unwrap();
        assert_eq!(v.mime_type, "image/png");
        assert_eq!(v.width, 64);
        assert_eq!(v.sha256.len(), 64);
    }

    #[test]
    fn rejects_wrong_format_and_dimensions_and_size() {
        // 非 PNG
        assert!(validate_branding_image(BrandingAssetKind::Logo, b"not an image").is_err());
        // 尺寸过小
        assert!(validate_branding_image(BrandingAssetKind::Logo, &png(8, 8)).is_err());
        // logo 超 1024
        assert!(validate_branding_image(BrandingAssetKind::Logo, &png(2000, 64)).is_err());
        // favicon 超 512
        assert!(validate_branding_image(BrandingAssetKind::Favicon, &png(600, 64)).is_err());
        // 空
        assert!(validate_branding_image(BrandingAssetKind::Logo, &[]).is_err());
        // 超大小上限（logo 512KB）
        let big = vec![0u8; 513 * 1024];
        assert!(validate_branding_image(BrandingAssetKind::Logo, &big).is_err());
    }

    #[test]
    fn favicon_rejects_ico_for_logo_kind() {
        // ICO 仅 favicon 允许：给 logo → 拒绝
        assert!(validate_branding_image(BrandingAssetKind::Logo, &ico(32, 32)).is_err());
        let v = validate_branding_image(BrandingAssetKind::Favicon, &ico(32, 32)).unwrap();
        assert_eq!(v.mime_type, "image/x-icon");
        assert_eq!((v.width, v.height), (32, 32));
    }

    // ---- #1874 恶意向量 ----

    #[test]
    fn rejects_png_with_bad_crc_or_truncated_chunks() {
        // CRC 篡改：翻转 IDAT 数据一个字节
        let mut v = png(64, 64);
        let len = v.len();
        v[len - 5] ^= 0xff; // IEND CRC 位
        assert!(validate_branding_image(BrandingAssetKind::Logo, &v).is_err());
        // 截断（无 IEND）
        let truncated = &png(64, 64)[..30];
        assert!(validate_branding_image(BrandingAssetKind::Logo, truncated).is_err());
    }

    #[test]
    fn rejects_png_idat_size_mismatch_decompression_bomb() {
        // IDAT 解压尺寸与声明不符
        assert!(validate_branding_image(BrandingAssetKind::Logo, &push_png(64, 64, false)).is_err());
    }

    #[test]
    fn rejects_ico_dib_dimension_mismatch_and_excessive_pixels() {
        // DIB 声明尺寸与目录不一致
        let mut bad = ico(32, 32);
        // 目录 raw w 改 16（DIB 内仍是 32）→ 不一致
        bad[6] = 16;
        assert!(validate_branding_image(BrandingAssetKind::Favicon, &bad).is_err());
        // 像素总量超 16M（256x256 目录声明 + DIB 声明 4096x4096 → 超限）
        let mut huge = ico(255, 255);
        huge[6] = 0; // raw 0 → 256
        huge[7] = 0;
        // DIB 内声明 4096x4096（offset 22+4=26 起 w、30 起 h*2）
        let w_pos = 22 + 4;
        huge[w_pos..w_pos + 4].copy_from_slice(&4096u32.to_le_bytes());
        huge[w_pos + 4..w_pos + 8].copy_from_slice(&(4096u32 * 2).to_le_bytes());
        assert!(validate_branding_image(BrandingAssetKind::Favicon, &huge).is_err());
    }
}
