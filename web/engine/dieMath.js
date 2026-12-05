// Pure 3D Western die state machine, 180-degree perspective mirror, and CSS matrix3d builder.
// Coordinate system: row 0 = North (top), row 6 = South (bottom); col 0 = West (left), col 6 = East (right).
// White ('W') starts on row 6 and advances North ('N'); Black ('B') starts on row 0 and advances South ('S').

export const DIRS = ["N", "S", "E", "W"];

export const INITIAL_DIE_W = Object.freeze({ top: 6, north: 4, east: 2 }); // south=3 (toward W), west=5, bottom=1
export const INITIAL_DIE_B = Object.freeze({ top: 6, north: 3, east: 5 }); // south=4 (toward W), north=3 (toward B), west=2, bottom=1

export function cloneDie(d) {
  return { top: d.top, north: d.north, east: d.east };
}

export function getFaces(d) {
  return {
    top: d.top,
    bottom: 7 - d.top,
    north: d.north,
    south: 7 - d.north,
    east: d.east,
    west: 7 - d.east,
  };
}

export function rollDie(d, dir) {
  const bot = 7 - d.top;
  const south = 7 - d.north;
  const west = 7 - d.east;
  switch (dir) {
    case "N":
      return { top: south, north: d.top, east: d.east };
    case "S":
      return { top: d.north, north: bot, east: d.east };
    case "E":
      return { top: west, north: d.north, east: d.top };
    case "W":
      return { top: d.east, north: d.north, east: bot };
    default:
      throw new Error(`Invalid roll direction: ${dir}`);
  }
}

export function mirrorCoord(r, c) {
  return [6 - r, 6 - c];
}

export function mirrorDir(dir) {
  switch (dir) {
    case "N":
      return "S";
    case "S":
      return "N";
    case "E":
      return "W";
    case "W":
      return "E";
    default:
      return dir;
  }
}

export function mirrorDie(d) {
  return {
    top: d.top,
    north: 7 - d.north,
    east: 7 - d.east,
  };
}

export function dieKey(d) {
  return `${d.top}:${d.north}:${d.east}`;
}

// Local cube face layout (CSS 3D right-handed rotation conventions, +X=East, +Y=South, +Z=Top):
// Face 6 = +Z, Face 1 = -Z, Face 3 = +Y (South), Face 4 = -Y (North), Face 2 = +X (East), Face 5 = -X (West).
function worldDirOfFace(face, die) {
  const f = getFaces(die);
  if (face === f.top) return [0, 0, 1];
  if (face === f.bottom) return [0, 0, -1];
  if (face === f.north) return [0, -1, 0];
  if (face === f.south) return [0, 1, 0];
  if (face === f.east) return [1, 0, 0];
  if (face === f.west) return [-1, 0, 0];
  throw new Error(`Invalid die state: ${JSON.stringify(die)}`);
}

// Returns 3x3 column vectors [colX, colY, colZ] and CSS matrix3d(...) string.
export function dieToRotationColumns(die) {
  const c1 = worldDirOfFace(2, die); // local +X
  const c2 = worldDirOfFace(3, die); // local +Y
  const c3 = worldDirOfFace(6, die); // local +Z
  return [c1, c2, c3];
}

export function dieToMatrix3d(die) {
  const [c1, c2, c3] = dieToRotationColumns(die);
  return `matrix3d(${c1[0]},${c1[1]},${c1[2]},0,${c2[0]},${c2[1]},${c2[2]},0,${c3[0]},${c3[1]},${c3[2]},0,0,0,0,1)`;
}

export function all24Orientations() {
  const seen = new Map();
  const queue = [INITIAL_DIE_W];
  seen.set(dieKey(INITIAL_DIE_W), INITIAL_DIE_W);
  while (queue.length) {
    const cur = queue.shift();
    for (const dir of DIRS) {
      const nxt = rollDie(cur, dir);
      const k = dieKey(nxt);
      if (!seen.has(k)) {
        seen.set(k, nxt);
        queue.push(nxt);
      }
    }
  }
  return Array.from(seen.values());
}
