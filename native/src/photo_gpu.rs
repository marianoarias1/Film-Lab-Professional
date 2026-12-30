// Native photo processing. WebGL is only the interactive overlay; this stage
// produces the float pixels used by both final previews and delivery.
use super::*;
use lightcraft_pipeline::DeepImage;

pub fn effect(
    rgb: &[f32],
    w: usize,
    h: usize,
    pass: lightcraft_gpu::PhotoEffect<'_>,
) -> Option<Vec<f32>> {
    let result = lightcraft_gpu::photo_effect(rgb, w, h, pass);
    #[cfg(test)]
    assert!(result.is_some(), "GPU effect fell back");
    result
}

pub fn compute(
    pixels: &Arc<Rgb32f>,
    info: &SourceInfo,
    cache: &StageCache,
    settings: &Settings,
    edge: usize,
    draft: bool,
) -> Option<DeepImage> {
    let mut request = RenderRequest::fit(edge, edge);
    request.depth = OutputDepth::F32Linear;
    if draft {
        request.quality = lightcraft_pipeline::Quality::Draft;
    }
    let leak = [
        settings.light_leak,
        settings.leak_x,
        settings.leak_y,
        settings.leak_size,
        settings.leak_temperature,
    ]
    .map(|x| x as f32);
    let mut deep =
        lightcraft_gpu::photo_linear(pixels, info, &settings.develop(info), &request, cache, leak)?;
    lab_effects::apply_with_backend(&mut deep, &settings.lab_effects, true);
    if settings.glow.enabled {
        let frame = lightcraft_pipeline::geometry::Frame::new(
            deep.width,
            deep.height,
            &settings.develop(info),
            true,
        );
        let mask = settings
            .glow
            .mask_id
            .and_then(|id| settings.masks.iter().find(|m| m.id == id && m.visible));
        glow::apply_quality(
            &mut deep,
            &settings.glow,
            mask.map(|m| (m, &frame)),
            true,
            true,
        );
    }
    surface::apply(&mut deep, settings, info);
    Some(deep)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn photo_compute_matches_native_reference() {
        if !lightcraft_gpu::available() {
            eprintln!(
                "No compute adapter: {:?}",
                lightcraft_gpu::unavailable_reason()
            );
            assert!(std::env::var_os("FILMLAB_REQUIRE_GPU").is_none());
            return;
        }
        let image = Arc::new(Rgb32f::from_fn(256, 160, |x, y| {
            let u = x as f32 / 255.;
            let v = y as f32 / 159.;
            [u * u, v * v, (u + v) * 0.32]
        }));
        let info = SourceInfo::default();
        let reference = StageCache::default();
        let device = StageCache::default();
        let mut s = Settings {
            process_version: 2,
            ..Default::default()
        };
        for step in 0..11 {
            match step {
                1 => {
                    s.exposure = -0.9;
                    s.highlights = 36.;
                    s.shadows = -18.;
                    s.contrast = 14.;
                }
                2 => {
                    s.curve = vec![[0., 0.], [0.4, 0.32], [1., 1.]];
                    s.vibrance = 20.;
                    s.hsl[1][1] = 14.;
                    s.temperature = 10.;
                }
                3 => {
                    s.masks = serde_json::from_value(json!([{"id":1,"components":[{"op":"add","shape":{"kind":"linear","start":{"x":0.0,"y":0.0},"end":{"x":1.0,"y":1.0}}}],"adjust":{"exposure":0.65,"saturation":15}}])).unwrap();
                }
                4 => {
                    s.sharpness = 35.;
                    s.denoise = 15.;
                    s.denoise_color = Some(20.);
                }
                5 => s.light_leak = 35.,
                6 => {
                    s.grain = 35.;
                    s.texture = 15.;
                    s.whites = 7.;
                    s.blacks = -2.;
                }
                7 => {
                    s.lab_effects.enabled = true;
                    s.lab_effects.mode = "motion".into();
                }
                8 => s.lab_effects.mode = "path".into(),
                9 => s.lab_effects.mode = "tiltShift".into(),
                10 => {
                    s.glow.enabled = true;
                    s.glow.amount = 50.;
                    s.glow.mask_id = Some(1);
                }
                _ => {}
            }
            let gpu = compute(&image, &info, &device, &s, 256, false)
                .unwrap_or_else(|| panic!("GPU failed {:?}", lightcraft_gpu::last_fallback()));
            let cpu = render_export(&image, &info, &reference, &s, 256).unwrap();
            let (DeepSamples::F32(a), DeepSamples::F32(b)) = (cpu.samples, gpu.samples) else {
                panic!()
            };
            assert_eq!(a.len(), b.len());
            let mean = a
                .iter()
                .zip(&b)
                .map(|(x, y)| (x - y).abs() as f64)
                .sum::<f64>()
                / a.len() as f64;
            let peak = a
                .iter()
                .zip(&b)
                .map(|(x, y)| (x - y).abs())
                .fold(0f32, f32::max);
            eprintln!("case {step}: mean {mean}, peak {peak}");
            assert!(mean < 0.001 && peak < 0.04);
        }
    }
}
