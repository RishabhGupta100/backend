// Works out which way each piece of text runs and puts the pieces in reading order.
// A strip often has the brand printed sideways and the dates printed upright, so each direction is kept apart.

/** Which way the photo would have to be turned to read the text, and where a point ends up after that turn. */
const TURNED = { 0: ([x, y]) => [x, y], 90: ([x, y]) => [-y, x], 180: ([x, y]) => [-x, -y], 270: ([x, y]) => [y, -x] };
const weight = ({ text, score }) => score * Math.min(text.length, 20);

const turnOf = ([x, y]) => (Math.abs(x) >= Math.abs(y) ? (x >= 0 ? 0 : 180) : (y >= 0 ? 270 : 90));

/** Picks the right way up. Short or doubtful pieces follow the rest, because "6/9902" can also be read upside down. */
function pickWay(pieces) {
  const flipped = pieces.reduce((sum, { ways }) => sum + weight(ways[1]) - weight(ways[0]), 0) > 0 ? 1 : 0;
  return pieces.map(({ ways, points, turn }) => {
    const [usual, other] = [ways[flipped], ways[1 - flipped]];
    const switched = /[a-z]{4}/i.test(other.text) && other.score > 0.8 && other.score > usual.score + 0.12;
    const upsideDown = switched !== Boolean(flipped);
    return { ...ways[upsideDown ? 1 : 0], points, turn: (turn + (upsideDown ? 180 : 0)) % 360 };
  });
}

/** found: [{ points: four corners, along: the direction the text runs in, ways: [reading, reading upside down] }] */
export function inReadingOrder(found, { height }) {
  const all = found.map(({ points, along, ways }) => {
    const turn = turnOf(along);
    // Down and up are the same line of text seen from two ends, and so are right and left.
    return turn === 90 || turn === 180 ? { points, turn: (turn + 180) % 360, ways: [ways[1], ways[0]] } : { points, turn, ways };
  });
  const pieces = [0, 270].flatMap((turn) => pickWay(all.filter((piece) => piece.turn === turn))).filter(({ text, score }) => text && score >= 0.5);
  const lines = [];
  for (const turn of [0, 90, 180, 270]) {
    const group = pieces.filter((piece) => piece.turn === turn).map((piece) => {
      const corners = piece.points.map(([x, y]) => TURNED[turn]([x / height, y / height])).sort((a, b) => a[0] - b[0]);
      const [start, end] = [corners.slice(0, 2), corners.slice(2)].map((pair) => [(pair[0][0] + pair[1][0]) / 2, (pair[0][1] + pair[1][1]) / 2]);
      return { ...piece, start, end, size: Math.hypot(corners[0][0] - corners[1][0], corners[0][1] - corners[1][1]) };
    });
    // Straighten the group, so text on a tilted pack still lines up in rows.
    const [dx, dy] = group.reduce(([x, y], { start, end }) => [x + end[0] - start[0], y + end[1] - start[1]], [0, 0]);
    const tilt = -Math.atan2(dy, dx || 1);
    const straight = ([x, y]) => [x * Math.cos(tilt) - y * Math.sin(tilt), x * Math.sin(tilt) + y * Math.cos(tilt)];
    for (const { text, score, points, start, end, size } of group) {
      const [a, b] = [straight(start), straight(end)];
      const xs = points.map(([x]) => x);
      const ys = points.map(([, y]) => y);
      lines.push({
        text, score, turn, height: size, x: [a[0], b[0]], y: (a[1] + b[1]) / 2,
        box: { left: Math.min(...xs), right: Math.max(...xs), top: Math.min(...ys), bottom: Math.max(...ys) },
      });
    }
  }
  return lines;
}

export const sameRow = (a, b) => a.turn === b.turn && Math.abs(a.y - b.y) < 0.55 * Math.min(a.height, b.height);
const overlap = (a, b) => Math.min(a.x[1], b.x[1]) - Math.max(a.x[0], b.x[0]);

/** The nearest piece to the right on the same row, or straight below. */
export function nextTo(line, others) {
  const right = others.filter((item) => item !== line && sameRow(line, item) && item.x[0] >= line.x[1] - line.height).sort((a, b) => a.x[0] - b.x[0])[0];
  if (right) return right;
  return others
    .filter((item) => item !== line && item.turn === line.turn && item.y > line.y && item.y - line.y < 2.2 * line.height && overlap(line, item) > 0)
    .sort((a, b) => a.y - b.y)[0];
}

/** The piece printed directly under this one. */
export const under = (line, others) => others
  .filter((item) => item !== line && item.turn === line.turn && item.y > line.y + 0.4 * line.height && item.y - line.y < 0.9 * (line.height + item.height) && overlap(line, item) > 0.4 * Math.min(line.x[1] - line.x[0], item.x[1] - item.x[0]))
  .sort((a, b) => a.y - b.y)[0];

/** Top to bottom, then left to right, with pieces that nearly touch joined into one. */
export function joinRows(lines, fits = () => true) {
  const rows = [];
  for (const line of [...lines].sort((a, b) => a.turn - b.turn || a.y - b.y)) {
    const row = rows.find((items) => sameRow(items.at(-1), line));
    if (row) row.push(line);
    else rows.push([line]);
  }
  return rows.flatMap((row) => row.sort((a, b) => a.x[0] - b.x[0]).reduce((joined, line) => {
    const last = joined.at(-1);
    if (!last || line.x[0] - last.x[1] > 1.2 * line.height || !fits(last, line)) return [...joined, { ...line, parts: [line] }];
    joined[joined.length - 1] = {
      ...last,
      text: `${last.text} ${line.text}`,
      score: Math.min(last.score, line.score),
      x: [last.x[0], Math.max(last.x[1], line.x[1])],
      parts: [...last.parts, line],
      box: { left: Math.min(last.box.left, line.box.left), right: Math.max(last.box.right, line.box.right), top: Math.min(last.box.top, line.box.top), bottom: Math.max(last.box.bottom, line.box.bottom) },
    };
    return joined;
  }, []));
}
