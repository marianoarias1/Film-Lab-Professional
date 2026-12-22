// Lossless display transport only. The export pipeline keeps the linear pixels.
use lightcraft_pipeline::{DeepImage, DeepSamples, OutputSpace};
use lightcraft_raster::Rgba8;
use std::sync::OnceLock;

fn encode(x: f32) -> u8 {
    (lightcraft_color::transfer::linear_to_srgb(x.clamp(0., 1.)) * 255. + 0.5) as u8
}

pub fn display(deep: &DeepImage) -> Rgba8 {
    display_into(deep, Vec::new())
}

pub fn display_into(deep: &DeepImage, mut data: Vec<[u8;4]>) -> Rgba8 {
    let DeepSamples::F32(rgb) = &deep.samples else { return deep.to_rgba8() };
    if deep.space != OutputSpace::Srgb { return deep.to_rgba8(); }
    // Only use a table entry when both endpoints round to the same sRGB byte.
    // Resolve every interval containing a quantization boundary with the original TRC.
    const N: usize = 16384;
    static TABLE: OnceLock<Vec<[u8; 2]>> = OnceLock::new();
    let table = TABLE.get_or_init(|| (0..N).map(|i| {
        [encode(i as f32 / N as f32), encode((i+1) as f32 / N as f32)]
    }).collect());
    let byte = |x: f32| {
        let [lo, hi] = table[((x * N as f32) as usize).min(N-1)];
        if lo == hi { lo } else { encode(x) }
    };
    data.resize(deep.width*deep.height, [0;4]);
    let mut image = Rgba8 {width:deep.width,height:deep.height,data};
    for (dst, p) in image.data.iter_mut().zip(rgb.chunks_exact(3)) {
        *dst = [byte(p[0]), byte(p[1]), byte(p[2]), 255];
    }
    image
}

// Top-down 32-bit BI_RGB. Chromium can decode this directly as an image.
pub fn bitmap(image: &Rgba8) -> Vec<u8> {
    let size = 54 + image.data.len()*4;
    let mut bytes = Vec::with_capacity(size);
    bytes.extend_from_slice(b"BM");
    for word in [size as u32, 0, 54, 40, image.width as u32, (-(image.height as i32)) as u32,
        (32 << 16) | 1, 0, (size-54) as u32, 0, 0, 0, 0] {
        bytes.extend_from_slice(&word.to_le_bytes());
    }
    for &[r,g,b,_] in &image.data { bytes.extend_from_slice(&[b,g,r,255]); }
    bytes
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn same_bytes_as_reference() {
        let image = DeepImage {width:1024,height:512,space:OutputSpace::Srgb,
            samples:DeepSamples::F32((0..1024*512*3).map(|i| i as f32 / 1500000. - 0.01).collect())};
        assert_eq!(display(&image).data, image.to_rgba8().data);
        let mut p = Rgba8::new(1,2);
        p.data[0] = [1,2,3,255];
        p.data[1] = [4,5,6,255];
        let bytes = bitmap(&p);
        assert_eq!(&bytes[22..26], &(-2i32).to_le_bytes());
        assert_eq!(&bytes[54..], &[3,2,1,255,6,5,4,255]);
    }
}
