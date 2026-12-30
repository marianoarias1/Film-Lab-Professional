// One editable decal in output coordinates. Same final pass on both photo backends.
use super::*;
use lightcraft_pipeline::{DeepImage, geometry::Frame};
use lightcraft_raster::Plane;

const W: usize = 2048;
const H: usize = 512;

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Layer {
    // Each column holds horizontal position and the two vertical endpoints.
    columns: [[f32; 3]; 3],
    bottom_x: Option<[f32; 3]>,
    corner: bool,
    rgb: [u8; 3],
    opacity: u8,
    mask_id: Option<u32>,
    alpha: String,
}

impl Layer {
    // Six ASCII hex digits per run: length (16 bits), coverage (8 bits).
    fn decode(&self, mut out: Option<&mut [u8]>) -> Result<()> {
        let err = "Textura de superficie inválida";
        if self.alpha.len() > W * H * 6 || !self.alpha.is_ascii() || self.alpha.len() % 6 != 0 {
            return Err(err.into());
        }
        let mut offset = 0;
        for i in (0..self.alpha.len()).step_by(6) {
            let run = u32::from_str_radix(&self.alpha[i..i+6], 16).map_err(|_| err)?;
            let count = (run >> 8) as usize;
            if count == 0 || offset + count > W * H { return Err(err.into()); }
            if let Some(data) = out.as_deref_mut() {
                data[offset..offset+count].fill(run as u8);
            }
            offset += count;
        }
        if offset != W * H { return Err(err.into()); }
        Ok(())
    }

    pub fn validate(&self) -> Result<()> {
        if self.opacity > 100 || self.columns.iter().any(|c|
            c.iter().any(|v| !(0.0..=1.0).contains(v)) || c[2] <= c[1])
            || self.bottom_x.is_some_and(|xs| xs.iter().any(|v| !(0.0..=1.0).contains(v)))
            || self.columns[0][0] >= self.columns[2][0]
            || (self.corner && self.columns.windows(2).any(|p| p[0][0] >= p[1][0])) {
            return Err("Geometría de superficie inválida".into());
        }
        self.decode(None)
    }
}

// Inverse bilinear coordinates for independently tilted edges. Both panels
// share the full seam, including its vertical texture coordinate.
fn uv(s: &Layer, xs: [f32;3], x: f32, y: f32) -> Option<(f32,f32)> {
    let cross = |x:f32,y:f32,u:f32,v:f32| x*v-y*u;
    let m = s.columns[1];
    let right = s.corner && cross(x-m[0],y-m[1],xs[1]-m[0],m[2]-m[1]) >= 0.;
    let i = if right {1} else {0};
    let j = if s.corner && !right {1} else {2};
    let (a,b) = (s.columns[i],s.columns[j]);
    let (ex,ey,dx,dy) = (b[0]-a[0],b[1]-a[1],xs[i]-a[0],a[2]-a[1]);
    let (fx,fy) = (xs[j]-b[0]-dx,b[2]-b[1]-dy);
    let (px,py) = (x-a[0],y-a[1]);
    let c = cross(px,py,dx,dy);
    let q = cross(ex,ey,dx,dy)-cross(px,py,fx,fy);
    let t = 2.*c/(q+(q*q+4.*cross(ex,ey,fx,fy)*c).max(0.).sqrt());
    let h = dy+t*fy;
    let v = (py-t*ey)/h;
    if !(-1e-6..=1.000001).contains(&t) || !(-1e-6..=1.000001).contains(&v) { return None; }
    let u = (i as f32+t*(b[2]-b[1])/h)*if s.corner {0.5} else {1.};
    Some((u.clamp(0.,1.),v.clamp(0.,1.)))
}

fn sample(data: &[u8], u: f32, v: f32) -> f32 {
    let x = (u*W as f32-0.5).clamp(0., (W-1) as f32);
    let y = (v*H as f32-0.5).clamp(0., (H-1) as f32);
    let (i,j) = (x as usize,y as usize);
    let (dx,dy) = (x-i as f32,y-j as f32);
    let row = |r: usize| data[r*W+i] as f32*(1.-dx) + data[r*W+(i+1).min(W-1)] as f32*dx;
    (row(j)*(1.-dy)+row((j+1).min(H-1))*dy)/255.
}

pub fn apply(d: &mut DeepImage, settings: &Settings, info: &SourceInfo) {
    let Some(s) = &settings.surface else { return };
    let DeepSamples::F32(rgb) = &mut d.samples else { return };
    let (w,h) = (d.width,d.height);
    if s.opacity == 0 || w == 0 || h == 0 { return; }
    let mut tex = vec![0u8; W*H];
    if s.decode(Some(&mut tex)).is_err() { return; }
    let coverage = if let Some(id) = s.mask_id {
        let Some(mask) = settings.masks.iter().find(|m| m.id == id && m.visible) else { return };
        let frame = Frame::new(w,h,&settings.develop(info),true);
        let scale = (1536.0 / w.max(h) as f32).min(1.);
        let (mw,mh) = (((w as f32*scale) as usize).max(1),((h as f32*scale) as usize).max(1));
        let mut source = Rgb32f::new(mw,mh);
        for (i,p) in source.data.iter_mut().enumerate() {
            let j = ((i/mw*h/mh)*w + i%mw*w/mw)*3;
            p.copy_from_slice(&rgb[j..j+3]);
        }
        let log = Plane::from_fn(mw,mh,|x,y| {
            let p = source.get(x,y);
            (p[0]*0.2126+p[1]*0.7152+p[2]*0.0722).max(1e-6).log2()
        });
        let mut region = mask.clone();
        region.adjust.amount = 100.;
        Some((lightcraft_pipeline::masks::evaluate_one(&region,&frame,mw,mh,&source,&log,0.,None),mw,mh))
    } else { None };
    let color = s.rgb.map(|c| {
        let v = c as f32/255.;
        if v <= 0.04045 { v/12.92 } else { ((v+0.055)/1.055).powf(2.4) }
    });
    let xs = s.bottom_x.unwrap_or_else(|| s.columns.map(|c| c[0]));
    let left = (s.columns[0][0].min(xs[0])*w as f32) as usize;
    let right = (s.columns[2][0].max(xs[2])*w as f32).ceil() as usize;
    let top = s.columns.iter().map(|c| (c[1]*h as f32) as usize).min().unwrap();
    let bottom = s.columns.iter().map(|c| (c[2]*h as f32).ceil() as usize).max().unwrap();
    for y in top..bottom.min(h) {
        for x in left..right.min(w) {
            let Some((u,v)) = uv(s,xs,(x as f32+0.5)/w as f32,(y as f32+0.5)/h as f32) else {continue};
            let mut a = sample(&tex,u,v)*s.opacity as f32/100.;
            if a == 0. { continue; }
            if let Some((m,mw,mh)) = &coverage {
                a *= m.get(x * *mw/w,y * *mh/h).clamp(0.,1.);
            }
            let i = (y*w+x)*3;
            for k in 0..3 { rgb[i+k] = rgb[i+k]*(1.-a) + color[k]*a; }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn preview_and_export_composite_the_same_pixels() {
        let pixels = Arc::new(Rgb32f::from_fn(80, 40, |_,_| [0.1;3]));
        let info = SourceInfo::default();
        let mut s = Settings::default();
        s.process_version = 2;
        s.surface = Some(Layer {
            columns:[[0.1,0.3,0.7],[0.4,0.,1.],[0.9,0.2,0.8]],
            bottom_x:None, corner:true, rgb:[255,0,0], opacity:100, mask_id:None,
            alpha: "ffffff".repeat(16)+"0010ff",
        });
        let preview = render_photo(&pixels,&info,&StageCache::default(),&s,80,false).unwrap();
        let export = render_export(&pixels,&info,&StageCache::default(),&s,80).unwrap();
        assert_eq!(preview,export);
        let DeepSamples::F32(data) = export.samples else { panic!() };
        let i = (20*export.width + 32)*3;
        assert_eq!(&data[i..i+3], &[1.,0.,0.]);
        assert_ne!(&data[..3], &[1.,0.,0.]);
    }

    #[test]
    fn seam_and_texture_bounds() {
        let mut layer = Layer {
            columns:[[0.,0.3,0.7],[0.4,0.,1.],[1.,0.2,0.8]],
            bottom_x:None, corner:true, rgb:[255;3], opacity:100, mask_id:None,
            alpha: "ffffff".repeat(16)+"0010ff",
        };
        assert!(layer.validate().is_ok());
        for xs in [[0.,0.4,1.],[0.,0.6,1.]] {
            for v in [0.,0.25,0.5,0.75,1.] {
                let x = 0.4+(xs[1]-0.4)*v;
                let (u,y) = uv(&layer,xs,x,v).unwrap();
                assert!((u-0.5).abs()<0.0001 && (y-v).abs()<0.0001);
            }
        }
        layer.alpha.push_str("0001ff");
        assert!(layer.validate().is_err());
    }
}
