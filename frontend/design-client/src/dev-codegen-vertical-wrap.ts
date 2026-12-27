/** SwiftUI does not provide a built-in wrapping column. Emit the supporting
 * Layout once, next to the generated View snippet (iOS 16+/macOS 13+). */
export const SWIFTUI_VERTICAL_WRAP = `
// Supporting layout (place outside the View body; requires SwiftUI Layout).
struct FutureoxVerticalFlow: Layout {
  var rowGap: CGFloat
  var columnGap: CGFloat
  var itemAlignment: String
  var justify: String
  var distributeColumns: Bool
  var hugWidth: Bool

  private func columns(_ sizes: [CGSize], height: CGFloat) -> [[Int]] {
    var result: [[Int]] = []
    var used: CGFloat = 0
    for index in sizes.indices {
      let size = sizes[index]
      if result.isEmpty || (!result[result.count - 1].isEmpty && used + rowGap + size.height > height) {
        result.append([index])
        used = size.height
      } else {
        result[result.count - 1].append(index)
        used += rowGap + size.height
      }
    }
    return result
  }

  private func naturalHeight(_ indices: [Int], _ sizes: [CGSize]) -> CGFloat {
    indices.reduce(CGFloat.zero) { $0 + sizes[$1].height } + rowGap * CGFloat(max(0, indices.count - 1))
  }

  private func spacing(available: CGFloat, content: CGFloat, gap: CGFloat, count: Int, mode: String) -> (CGFloat, CGFloat) {
    guard count > 0 else { return (0, gap) }
    let free = max(0, available - content - gap * CGFloat(max(0, count - 1)))
    switch mode {
    case "center", "unsafe-center": return ((available - content - gap * CGFloat(max(0, count - 1))) / 2, gap)
    case "end", "unsafe-end": return (available - content - gap * CGFloat(max(0, count - 1)), gap)
    case "space-between": return (0, count > 1 ? gap + free / CGFloat(count - 1) : gap)
    case "space-around": return (free / CGFloat(count) / 2, gap + free / CGFloat(count))
    case "space-evenly": return (free / CGFloat(count + 1), gap + free / CGFloat(count + 1))
    default: return (0, gap)
    }
  }

  func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
    let sizes = subviews.map { $0.sizeThatFits(.unspecified) }
    let limit = proposal.height.flatMap { $0.isFinite ? max(0, $0) : nil } ?? .greatestFiniteMagnitude
    let groups = columns(sizes, height: limit)
    let widths = groups.map { group in group.map { sizes[$0].width }.max() ?? 0 }
    let naturalWidth = widths.reduce(0, +) + columnGap * CGFloat(max(0, widths.count - 1))
    let naturalH = groups.map { naturalHeight($0, sizes) }.max() ?? 0
    let resultHeight = proposal.height.flatMap { $0.isFinite ? max(0, $0) : nil } ?? naturalH
    let resultWidth = hugWidth ? naturalWidth : (proposal.width.flatMap { $0.isFinite ? $0 : nil } ?? naturalWidth)
    return CGSize(width: max(0, resultWidth), height: max(0, resultHeight))
  }

  func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
    let sizes = subviews.map { $0.sizeThatFits(.unspecified) }
    let groups = columns(sizes, height: max(0, bounds.height))
    let widths = groups.map { group in group.map { sizes[$0].width }.max() ?? 0 }
    let (startX, gapX) = spacing(available: bounds.width, content: widths.reduce(0, +), gap: columnGap, count: groups.count, mode: distributeColumns ? "space-between" : "start")
    var x = bounds.minX + startX
    for (column, indices) in groups.enumerated() {
      let content = indices.reduce(CGFloat.zero) { $0 + sizes[$1].height }
      let (startY, gapY) = spacing(available: bounds.height, content: content, gap: rowGap, count: indices.count, mode: justify)
      var y = bounds.minY + startY
      for index in indices {
        let size = sizes[index]
        let spare = widths[column] - size.width
        let offsetX = itemAlignment == "center" || itemAlignment == "unsafe-center" ? spare / 2 : (itemAlignment == "end" || itemAlignment == "unsafe-end" ? spare : 0)
        subviews[index].place(at: CGPoint(x: x + offsetX, y: y), anchor: .topLeading, proposal: ProposedViewSize(width: size.width, height: size.height))
        y += size.height + gapY
      }
      x += widths[column] + gapX
    }
  }
}
`

/** SwiftUI does not provide a built-in wrapping row. Emit the supporting
 * Layout once, next to the generated View snippet (iOS 16+/macOS 13+). */
export const SWIFTUI_HORIZONTAL_WRAP = `
// Supporting layout (place outside the View body; requires SwiftUI Layout).
struct FutureoxHorizontalFlow: Layout {
  var columnGap: CGFloat
  var rowGap: CGFloat
  var itemAlignment: String
  var justify: String
  var distributeRows: Bool
  var hugHeight: Bool

  private func rows(_ sizes: [CGSize], width: CGFloat) -> [[Int]] {
    var result: [[Int]] = []
    var used: CGFloat = 0
    for index in sizes.indices {
      let size = sizes[index]
      if result.isEmpty || (!result[result.count - 1].isEmpty && used + columnGap + size.width > width) {
        result.append([index])
        used = size.width
      } else {
        result[result.count - 1].append(index)
        used += columnGap + size.width
      }
    }
    return result
  }

  private func naturalWidth(_ indices: [Int], _ sizes: [CGSize]) -> CGFloat {
    indices.reduce(CGFloat.zero) { $0 + sizes[$1].width } + columnGap * CGFloat(max(0, indices.count - 1))
  }

  private func spacing(available: CGFloat, content: CGFloat, gap: CGFloat, count: Int, mode: String) -> (CGFloat, CGFloat) {
    guard count > 0 else { return (0, gap) }
    let free = max(0, available - content - gap * CGFloat(max(0, count - 1)))
    switch mode {
    case "center", "unsafe-center": return ((available - content - gap * CGFloat(max(0, count - 1))) / 2, gap)
    case "end", "unsafe-end": return (available - content - gap * CGFloat(max(0, count - 1)), gap)
    case "space-between": return (0, count > 1 ? gap + free / CGFloat(count - 1) : gap)
    case "space-around": return (free / CGFloat(count) / 2, gap + free / CGFloat(count))
    case "space-evenly": return (free / CGFloat(count + 1), gap + free / CGFloat(count + 1))
    default: return (0, gap)
    }
  }

  func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
    let sizes = subviews.map { $0.sizeThatFits(.unspecified) }
    let limit = proposal.width.flatMap { $0.isFinite ? max(0, $0) : nil } ?? .greatestFiniteMagnitude
    let groups = rows(sizes, width: limit)
    let heights = groups.map { group in group.map { sizes[$0].height }.max() ?? 0 }
    let naturalHeight = heights.reduce(0, +) + rowGap * CGFloat(max(0, heights.count - 1))
    let naturalW = groups.map { naturalWidth($0, sizes) }.max() ?? 0
    let resultWidth = proposal.width.flatMap { $0.isFinite ? max(0, $0) : nil } ?? naturalW
    let resultHeight = hugHeight ? naturalHeight : (proposal.height.flatMap { $0.isFinite ? $0 : nil } ?? naturalHeight)
    return CGSize(width: max(0, resultWidth), height: max(0, resultHeight))
  }

  func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
    let sizes = subviews.map { $0.sizeThatFits(.unspecified) }
    let groups = rows(sizes, width: max(0, bounds.width))
    let heights = groups.map { group in group.map { sizes[$0].height }.max() ?? 0 }
    let (startY, gapY) = spacing(available: bounds.height, content: heights.reduce(0, +), gap: rowGap, count: groups.count, mode: distributeRows ? "space-between" : "start")
    var y = bounds.minY + startY
    for (row, indices) in groups.enumerated() {
      let content = indices.reduce(CGFloat.zero) { $0 + sizes[$1].width }
      let (startX, gapX) = spacing(available: bounds.width, content: content, gap: columnGap, count: indices.count, mode: justify)
      var x = bounds.minX + startX
      for index in indices {
        let size = sizes[index]
        let spare = heights[row] - size.height
        let offsetY = itemAlignment == "center" || itemAlignment == "unsafe-center" ? spare / 2 : (itemAlignment == "end" || itemAlignment == "unsafe-end" ? spare : 0)
        subviews[index].place(at: CGPoint(x: x, y: y + offsetY), anchor: .topLeading, proposal: ProposedViewSize(width: size.width, height: size.height))
        x += size.width + gapX
      }
      y += heights[row] + gapY
    }
  }
}
`
