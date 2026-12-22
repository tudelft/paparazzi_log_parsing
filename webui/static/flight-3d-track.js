// The flight paths in the 3D view, in local metres.
// From flight-*.js: alt(), geographicPosition(), LayerColors, Marks3d, PathWindow, ViewOptions.
window.Track3d = (() => {
  const METRES_PER_DEGREE = 111320;
  const LINE_GAP_S = 5;  // the path is interrupted where points are further apart
  const SHADOW_HEIGHT_M = .05;  // just above the ground
  const MAX_DROPS = 120;  // lines down to the ground, per piece of the path
  const TAKEOFF_COLOR = '#1a7f37';
  const LANDING_COLOR = '#c62828';

  // Gives toLocal(lat, lon, height): metres around `origin`, x east, y up, z south (three.js is right-handed with y up)
  function localFrame(origin) {
    const metresPerDegreeEast = METRES_PER_DEGREE * Math.cos(origin.lat * Math.PI / 180);
    return (lat, lon, height) => new THREE.Vector3(
      (lon - origin.lon) * metresPerDegreeEast,
      height,
      -(lat - origin.lat) * METRES_PER_DEGREE,
    );
  }

  // A path in local metres, its heights above the first position (stretched by Height ×).
  // pieces: the positions, a new piece after each gap; samples: [{t, position, point, index}]; byIndex: the samples by
  // their index in the path.
  function create(path, positionOf, toLocal) {
    const first = path.find(point => geographicPosition(positionOf(point)) && alt(point) != null);
    const startHeight = first ? alt(first) : 0;
    const pieces = [];
    const samples = [];
    let piece = null;
    path.forEach((point, index) => {
      const place = positionOf(point);
      if (!geographicPosition(place)) {
        piece = null;
        return;
      }
      if (!piece || point.time_s - samples.at(-1).t > LINE_GAP_S) pieces.push(piece = []);
      const height = Math.max(0, (alt(point) ?? startHeight) - startHeight) * ViewOptions.heightScale();
      const position = toLocal(place.lat, place.lon, height);
      piece.push(position);
      samples.push({t: point.time_s, position, point, index});
    });
    return {pieces, samples, byIndex: new Map(samples.map(sample => [sample.index, sample]))};
  }

  // ---- Drawing

  function draw(scene, track, color, opacity = 1) {
    const times = PathWindow.split(track.samples.map(sample => sample.t), track.pieces);
    track.pieces.forEach((piece, i) => {
      if (piece.length > 1) drawPiece(scene, piece, times[i], color, opacity);
    });
  }

  // The path, and to read its height (both with Height lines) its shadow on the ground and a thin curtain down to it
  function drawPiece(scene, piece, times, color, opacity) {
    const geometryOf = points => new THREE.BufferGeometry().setFromPoints(points);
    const path = new THREE.LineBasicMaterial({color, transparent: opacity < 1, opacity});
    const shadow = new THREE.LineBasicMaterial({color: '#000', transparent: true, opacity: .25});
    const curtain = new THREE.LineBasicMaterial({color, transparent: true, opacity: .18});
    const shadowPoints = piece.map(position => Marks3d.below(position, SHADOW_HEIGHT_M));
    const drops = dropsOf(piece, times);
    const addLine = (line, lineTimes) => scene.add(PathWindow.setTimes(line, lineTimes));
    addLine(new THREE.Line(geometryOf(piece), path), times);
    addLine(ViewOptions.heightLine(new THREE.Line(geometryOf(shadowPoints), shadow)), times);
    addLine(ViewOptions.heightLine(new THREE.LineSegments(geometryOf(drops.points), curtain)), drops.times);
  }

  // Two points per line down, with their times
  function dropsOf(piece, times) {
    const step = Math.max(1, Math.round(piece.length / MAX_DROPS));
    const isDropped = (item, i) => i % step === 0;
    return {
      points: piece.filter(isDropped).flatMap(position => [position, Marks3d.below(position)]),
      times: times.filter(isDropped).flatMap(time => [time, time]),
    };
  }

  // The estimate across each break of the path, dashed
  function drawBreaks(scene, track, size) {
    const ends = track.pieces.slice(1).flatMap((piece, i) => [track.pieces[i].at(-1), piece[0]]);
    if (!ends.length) return;
    const style = {color: LayerColors.of('path'), dash: size * .008, gap: size * .01, opacity: .7};
    const times = PathWindow.split(track.samples.map(sample => sample.t), track.pieces);
    const from = times.slice(0, -1).flatMap(piece => [piece.at(-1), piece.at(-1)]);
    const until = times.slice(1).flatMap(piece => [piece[0], piece[0]]);
    scene.add(PathWindow.setTimes(Marks3d.dashedLines(ends, style), from, until));
  }

  // Takeoff and landing: small dots on the ground
  function drawEnds(scene, track, radius) {
    if (!track.samples.length) return;
    for (const [sample, color] of [[track.samples[0], TAKEOFF_COLOR], [track.samples.at(-1), LANDING_COLOR]]) {
      const ball = Marks3d.ball(color, radius);
      ball.position.copy(Marks3d.below(sample.position));
      scene.add(ball);
    }
  }

  return {create, draw, drawBreaks, drawEnds, localFrame};
})();
