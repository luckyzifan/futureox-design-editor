"""Time just the FIG image handoff, after ZIP expansion. No decoder or filesystem I/O is timed."""
from pathlib import Path
import os
import subprocess
import tempfile

root = Path(__file__).resolve().parents[2]
path = 'design-studio/crates/design-kernel/src/fig.rs'
base = '306aebb022c0cd77d67704c163cef5ceb2fc6c18'
old = subprocess.check_output(['git', 'show', f'{base}:{path}'], cwd=root, text=True)
new = (root / path).read_text(encoding='utf-8')
a = old.index('    let mut images = BTreeMap::new();', old.index('fn parse_fig_archive('))
b = old.index('    // kiwi blobs:', a)
c = new.index('fn take_archive_images(')
d = new.index('fn parse_fig_archive(', c)
code = '''use std::{collections::BTreeMap, hint::black_box, time::Instant};
fn cloned(files: BTreeMap<String, Vec<u8>>) -> BTreeMap<String, Vec<u8>> {
''' + old[a:b] + '    images\n}\n' + new[c:d] + '''
fn main() {
    let mut times = [Vec::new(), Vec::new()];
    for round in 0..7 {
        for mode in [0, 1, 1, 0] {
            let files: BTreeMap<_, _> = (0..8).map(|i|
                (format!("images/{i}"), vec![i as u8; 512 * 1024])).collect();
            let addresses: Vec<_> = files.values().map(|v| v.as_ptr()).collect();
            let start = Instant::now();
            let images = black_box(if mode == 0 { cloned(files) } else { take_archive_images(files) });
            let ms = start.elapsed().as_secs_f64() * 1000.;
            assert_eq!(images.len(), 8);
            for (i, (key, data)) in images.iter().enumerate() {
                assert_eq!(*key, i.to_string());
                assert_eq!(addresses[i] == data.as_ptr(), mode == 1);
                assert!(data.len() == 512 * 1024 && data.iter().all(|&byte| byte == i as u8));
            }
            if round > 0 { times[mode].push(ms); }
        }
    }
    for (mode, mut v) in times.into_iter().enumerate() {
        v.sort_by(f64::total_cmp);
        println!("moved={} samples={} median_ms={:.5}", mode == 1, v.len(), (v[5]+v[6])/2.);
    }
}
'''
with tempfile.TemporaryDirectory(prefix='fig-images-') as temp:
    source = Path(temp) / 'main.rs'
    output = Path(temp) / ('probe.exe' if os.name == 'nt' else 'probe')
    source.write_text(code, encoding='utf-8')
    subprocess.run(['rustc', '--edition=2024', '-O', str(source), '-o', str(output)], cwd=root, check=True)
    subprocess.run([str(output)], cwd=root, check=True)
