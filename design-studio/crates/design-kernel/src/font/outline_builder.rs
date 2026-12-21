use super::{Command, Path, Point};

pub(super) fn check_font(data: &[u8]) -> Result<(), String> {
    if data.len() > crate::capacity::document_font_bytes_limit() * 2 || ttf_parser::Face::parse(data, 0).is_err() {
        Err("Unsupported or oversized font".into())
    } else {
        Ok(())
    }
}
pub(super) struct Builder<'a> {
    pub(super) path: &'a mut Path,
    pub(super) x: f64,
    pub(super) y: f64,
    pub(super) scale: f64,
}
impl Builder<'_> {
    fn p(&self, x: f32, y: f32) -> Point {
        Point::new(
            self.x + x as f64 * self.scale,
            self.y - y as f64 * self.scale,
        )
    }
}
impl ttf_parser::OutlineBuilder for Builder<'_> {
    fn move_to(&mut self, x: f32, y: f32) {
        self.path.commands.push(Command::Move(self.p(x, y)));
    }
    fn line_to(&mut self, x: f32, y: f32) {
        self.path.commands.push(Command::Line(self.p(x, y)));
    }
    fn quad_to(&mut self, x1: f32, y1: f32, x: f32, y: f32) {
        self.path
            .commands
            .push(Command::Quad(self.p(x1, y1), self.p(x, y)));
    }
    fn curve_to(&mut self, x1: f32, y1: f32, x2: f32, y2: f32, x: f32, y: f32) {
        self.path
            .commands
            .push(Command::Cubic(self.p(x1, y1), self.p(x2, y2), self.p(x, y)));
    }
    fn close(&mut self) {
        self.path.commands.push(Command::Close);
    }
}
