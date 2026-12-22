// One speculative grade and at most one decoded successor. Only the foreground
// request can encode, write files, send progress or publish diagnostics.
use super::*;
use std::thread::{Builder, JoinHandle};
use lightcraft_pipeline::DeepImage;

pub struct Frame {
    pub image: DeepImage,
    pub gpu: bool,
    pub decode_ms: f64,
    pub grade_ms: f64,
    pub prefetched: bool,
    pub overlapped: bool,
}

struct Input(Photo, f64);
struct Decode(PhotoStamp, JoinHandle<Option<Input>>);
struct Pending(PhotoStamp, Value, JoinHandle<Option<(Frame, Option<Decode>)>>);

#[derive(Default)]
pub struct Pipeline {
    pending: Option<Pending>,
    decode: Option<Decode>,
    pub rgba: Vec<[u8;4]>,
}

fn read(path: &str, speculative: bool) -> Result<Input> {
    let start = Instant::now();
    let p = if speculative {
        load_photo(path, usize::MAX, true)?
    } else {
        photo(path, usize::MAX)?
    };
    Ok(Input(p, start.elapsed().as_secs_f64()*1000.))
}

fn preload(path: &str) -> Option<Decode> {
    let stamp = photo_stamp(path)?;
    if stamp.1 > 48 * 1024 * 1024 { return None; }
    let filename = stamp.0.clone();
    let handle = Builder::new().name("photo-decode".into()).spawn(move || {
        read(&filename, true).ok()
    }).ok()?;
    Some(Decode(stamp, handle))
}

fn grade(input: Input, settings: &Settings, gpu: bool, prefetched: bool) -> Result<Frame> {
    let Input(p, decode_ms) = input;
    let start = Instant::now();
    let edge = p.width.max(p.height);
    let accelerated = if gpu {
        photo_gpu::compute(&p.pixels, &p.info, &p.cache, settings, edge, false)
    } else { None };
    let used_gpu = accelerated.is_some();
    let image = match accelerated {
        Some(image) => image,
        None => render_export(&p.pixels, &p.info, &p.cache, settings, edge)?,
    };
    Ok(Frame { image, gpu:used_gpu, decode_ms, grade_ms:start.elapsed().as_secs_f64()*1000.,
        prefetched, overlapped:false })
}

impl Pipeline {
    pub fn clear(&mut self) {
        if let Some(Pending(_,_,worker)) = self.pending.take() {
            if let Ok(Some((_,Some(Decode(_,next))))) = worker.join() { let _ = next.join(); }
        }
        if let Some(Decode(_,worker)) = self.decode.take() { let _ = worker.join(); }
        self.rgba = Vec::new();
    }

    pub fn develop(&mut self, r: &Value, settings: &Settings, cancel: Arc<AtomicBool>) -> Result<Frame> {
        let path = r["path"].as_str().unwrap_or("");
        let gpu = r["gpu"] == true;
        let enabled = r["pipeline"] == true && r["directPhoto"] == true;
        if !enabled { self.clear(); }
        let mut ready = None;
        if let Some(Pending(stamp, expected, worker)) = self.pending.take() {
            if let Ok(Some((mut frame, next))) = worker.join() {
                self.decode = next;
                if gpu && expected == r["settings"] && photo_stamp(path).as_ref() == Some(&stamp) {
                    frame.overlapped = true;
                    ready = Some(frame);
                }
            }
        }
        if cancel.load(Ordering::Relaxed) { return Err("Exportación cancelada".into()); }
        let next = &r["nextPhoto"];
        let next_path = next["path"].as_str().filter(|_| enabled);
        let frame = if let Some(frame) = ready {
            frame
        } else {
            let cached = self.decode.take().and_then(|Decode(stamp,worker)| {
                let input = worker.join().ok()??;
                (photo_stamp(path).as_ref() == Some(&stamp)).then_some(input)
            });
            let prefetched = cached.is_some();
            let input = match cached { Some(p) => p, None => read(path,false)? };
            if cancel.load(Ordering::Relaxed) { return Err("Exportación cancelada".into()); }
            self.decode = next_path.and_then(preload);
            grade(input,settings,gpu,prefetched)?
        };
        if frame.gpu && !cancel.load(Ordering::Relaxed) {
            if let Some(Decode(stamp,worker)) = self.decode.take() {
                if next_path != Some(stamp.0.as_str()) {
                    let _ = worker.join();
                } else {
                    let expected = next["settings"].clone();
                    let following = r["followingPath"].as_str().map(str::to_owned);
                    let raw = expected.clone();
                    let handle = Builder::new().name("photo-grade".into()).spawn(move || {
                        let input = worker.join().ok()??;
                        if cancel.load(Ordering::Relaxed) { return None; }
                        let mut settings: Settings = serde_json::from_value(raw).ok()?;
                        settings.validate().ok()?;
                        settings.process_version = 2;
                        let next = following.as_deref().and_then(preload);
                        let result = grade(input,&settings,true,true);
                        match result {
                            Ok(image) => Some((image,next)),
                            Err(_) => {
                                if let Some(Decode(_,worker)) = next { let _ = worker.join(); }
                                None
                            }
                        }
                    });
                    if let Ok(handle) = handle { self.pending = Some(Pending(stamp,expected,handle)); }
                }
            }
        }
        Ok(frame)
    }
}
