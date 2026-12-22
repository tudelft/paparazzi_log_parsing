// The artificial horizon of the instruments (flight-instruments.js): the attitude as seen from the aircraft.
window.Horizon = (() => {
  const WIDTH = 194;
  const HEIGHT = 100;
  const MIDDLE_X = WIDTH / 2;
  const MIDDLE_Y = HEIGHT / 2;
  const PX_PER_DEGREE = 2;
  const REACH = 400;  // of the sky and the ground: no edge in view at any roll and pitch
  const LADDER_STEP_DEG = 10;
  const LADDER_HALF_WIDTH = 16;

  // A line of the pitch ladder, with its angle beside it
  function ladderLine(degrees) {
    const y = MIDDLE_Y - degrees * PX_PER_DEGREE;
    const left = MIDDLE_X - LADDER_HALF_WIDTH;
    const right = MIDDLE_X + LADDER_HALF_WIDTH;
    return `<path d="M${left} ${y}H${right}"/><text x="${right + 4}" y="${y + 3}">${Math.abs(degrees)}</text>`;
  }

  function ladder() {
    const lines = [];
    for (let degrees = LADDER_STEP_DEG; degrees <= 90; degrees += LADDER_STEP_DEG) {
      lines.push(ladderLine(degrees), ladderLine(-degrees));
    }
    return lines.join('');
  }

  const html = () => `
    <svg class="horizon" viewBox="0 0 ${WIDTH} ${HEIGHT}" role="img" aria-label="Artificial horizon">
      <g class="hz-ball">
        <rect class="hz-sky" x="${-REACH}" y="${MIDDLE_Y - REACH}" width="${2 * REACH}" height="${REACH}"/>
        <rect class="hz-ground" x="${-REACH}" y="${MIDDLE_Y}" width="${2 * REACH}" height="${REACH}"/>
        <path d="M${-REACH} ${MIDDLE_Y}H${REACH}"/>
        ${ladder()}
      </g>
      <path class="hz-aircraft" d="M57 50H85L97 58L109 50H137"/>
    </svg>
    <div class="hz-angles"></div>`;

  // Shows {roll, pitch} in degrees in the element with html(); null: not known
  function draw(box, attitude) {
    const ball = box.querySelector('.hz-ball');
    ball.style.display = attitude ? '' : 'none';
    box.querySelector('.hz-angles').textContent = attitude
      ? `Roll ${attitude.roll.toFixed(0)}° · Pitch ${attitude.pitch.toFixed(0)}°`
      : 'No attitude';
    if (!attitude) return;
    const turn = `rotate(${-attitude.roll} ${MIDDLE_X} ${MIDDLE_Y})`;
    ball.setAttribute('transform', `${turn} translate(0 ${attitude.pitch * PX_PER_DEGREE})`);
  }

  return {draw, html};
})();
