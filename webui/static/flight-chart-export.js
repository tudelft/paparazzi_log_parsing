// Saves the charts as an image or a PDF, made in the browser: what the user sees now (the same charts and zoom, the
// 3D view when it is open), so nothing they may not see. Always in the light colours.
// The export is a column of blocks {height, draw(ctx, top)}, on one image or on A4 pages.
// All charts together also have the logo of the site at the top, and the logos and text of the footer of the pages.
// From theme-*.js: SITE. From flight-*.js: D, view3d, rel(), fmtTime(), spanT(), Charts, FlightBattery, FlightModes,
// LineColors, MessageSeries, Overlap, PdfPages, Series, SeriesFilter, SpectrumChart, ViewSwitch.
window.ChartExport = (() => {
  const SCALE = 2;  // image pixels per pixel here
  const PAGE_WIDTH = 1000;
  const PAGE_HEIGHT = 1414;  // of A4 at this width
  const MARGIN = 40;
  const WIDTH = PAGE_WIDTH - 2 * MARGIN;
  const GAP = 18;  // between blocks
  const HEAD_HEIGHT = 48;
  const LOGO_MAX = {width: 200, height: 44};
  const FOOTER_BOTTOM = 24;  // below the footer
  const FOOTER_HEIGHT = 28;
  const FOOTER_LOGO_MAX = {width: 120, height: FOOTER_HEIGHT};
  const FOOTER_LOGO_AREA = 1700;
  const LOGO_PIXELS = 1200;  // width to read a logo at, for a sharp print
  const FOOTER_ROOM = 66;  // from the end of the charts to the end of the page
  const CHART_HEIGHT = 190;
  const TALL_HEIGHT = 260;  // of a chart that is not over time
  const MAX_VIEW_HEIGHT = 480;
  const LINE = 18;  // height of a line of text
  const PLOT_SIDE = 58;  // left and right of the plot in a chart (flight-charts.js)
  const MODES_HEIGHT = 18;
  const SWATCH = 9;
  const TEXT_COLOR = '#1d2733';
  const MUTE_COLOR = '#6b7785';
  const FONT = 'system-ui, sans-serif';
  const GROUND_CREDIT = 'Ground and buildings: © OpenStreetMap contributors, PDOK, 3D BAG';
  const WAIT_MS = 200;
  const measuring = document.createElement('canvas').getContext('2d');

  function write(ctx, text, x, y, {size = 13, weight = 400, color = TEXT_COLOR, align = 'left', maxWidth} = {}) {
    ctx.font = `${weight} ${size}px ${FONT}`;
    ctx.fillStyle = color;
    ctx.textAlign = align;
    ctx.textBaseline = 'top';
    ctx.fillText(text, x, y, maxWidth);
  }

  // ---- The logos and the footer (branding.py)

  // {image, width, height} of a logo, without the empty space around it; null when it cannot be read, as the export
  // goes on without. area: so that a wide and a high logo look equally large
  async function readLogo({name}, max, area = Infinity) {
    const image = new Image();
    image.src = `/logos/${encodeURIComponent(name)}.svg`;  // that for a light background
    try {
      await image.decode();
    } catch {
      return null;
    }
    const trimmed = trim(image);
    if (!trimmed) return null;
    const {width, height} = trimmed;
    const scale = Math.min(max.width / width, max.height / height, Math.sqrt(area / (width * height)));
    return {image: trimmed, width: width * scale, height: height * scale};
  }

  // The part of an image that is not transparent, on a canvas; null when nothing is
  function trim(image) {
    const canvas = document.createElement('canvas');
    canvas.width = LOGO_PIXELS;
    canvas.height = Math.round(LOGO_PIXELS * image.naturalHeight / image.naturalWidth) || 1;
    const ctx = canvas.getContext('2d', {willReadFrequently: true});
    ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
    const {data} = ctx.getImageData(0, 0, canvas.width, canvas.height);
    const box = {left: canvas.width, top: canvas.height, right: -1, bottom: -1};
    for (let i = 3; i < data.length; i += 4) {
      if (!data[i]) continue;
      const x = (i >> 2) % canvas.width;
      const y = Math.floor((i >> 2) / canvas.width);
      box.left = Math.min(box.left, x);
      box.right = Math.max(box.right, x);
      box.top = Math.min(box.top, y);
      box.bottom = Math.max(box.bottom, y);
    }
    if (box.right < 0) return null;
    const part = document.createElement('canvas');
    part.width = box.right - box.left + 1;
    part.height = box.bottom - box.top + 1;
    part.getContext('2d').drawImage(canvas, -box.left, -box.top);
    return part;
  }

  async function readBrand() {
    const logos = (SITE.footer_logos || []).map(logo => readLogo(logo, FOOTER_LOGO_MAX, FOOTER_LOGO_AREA));
    return {
      logo: SITE.logo && await readLogo(SITE.logo, LOGO_MAX),
      footerLogos: (await Promise.all(logos)).filter(Boolean),
      text: SITE.footer_text || SITE.name,
    };
  }

  function drawFooter(ctx, {footerLogos, text}, pageHeight, pageText) {
    const top = pageHeight - FOOTER_BOTTOM - FOOTER_HEIGHT;
    let left = MARGIN;
    for (const {image, width, height} of footerLogos) {
      ctx.drawImage(image, left, top + FOOTER_HEIGHT - height, width, height);
      left += width + 18;
    }
    const textTop = top + FOOTER_HEIGHT - 12;
    const style = {size: 11, color: MUTE_COLOR};
    write(ctx, text, left, textTop, {...style, maxWidth: PAGE_WIDTH - MARGIN - 100 - left});
    write(ctx, pageText, PAGE_WIDTH - MARGIN, textTop, {...style, align: 'right'});
  }

  // ---- The blocks

  // logo: at the right, for all charts together
  function headBlock(logo) {
    const {entry} = D;
    const [from, to] = spanT();
    const facts = [fmtTime(entry.takeoff_utc), entry.project_name, entry.takeoff_place, `shown: ${rel(from)} to ${rel(to)}`];
    const maxWidth = WIDTH - (logo ? logo.width + 20 : 0);
    return {
      height: HEAD_HEIGHT,
      draw(ctx, top) {
        write(ctx, entry.aircraft || 'Flight', MARGIN, top, {size: 22, weight: 700, maxWidth});
        write(ctx, facts.filter(Boolean).join(' · '), MARGIN, top + 30, {color: MUTE_COLOR, maxWidth});
        if (logo) ctx.drawImage(logo.image, PAGE_WIDTH - MARGIN - logo.width, top, logo.width, logo.height);
      },
    };
  }

  // The 3D view as it is now. The map cannot be saved: its images come from other sites.
  function viewBlock() {
    if (!ViewSwitch.is3d() || !view3d) return null;
    const {domElement} = view3d.renderer;
    if (!domElement.width || !domElement.height) return null;
    const copy = document.createElement('canvas');
    copy.width = domElement.width;
    copy.height = domElement.height;
    view3d.render();  // the browser clears the drawing after showing it
    copy.getContext('2d').drawImage(domElement, 0, 0);
    const scale = Math.min(WIDTH / copy.width, MAX_VIEW_HEIGHT / copy.height);
    const width = copy.width * scale;
    const height = copy.height * scale;
    const left = MARGIN + (WIDTH - width) / 2;
    const credit = view3d.ground ? GROUND_CREDIT : '';
    return {
      height: height + (credit ? LINE : 0),
      draw(ctx, top) {
        ctx.drawImage(copy, left, top, width, height);
        write(ctx, credit, left, top + height + 4, {size: 10, color: MUTE_COLOR});
      },
    };
  }

  // The flight modes, on the time axis of the charts
  function modesBlock() {
    const [t0, t1] = spanT();
    const parts = FlightModes.parts().filter(part => part.t1 > t0 && part.t0 < t1);
    if (!parts.length) return null;
    const left = MARGIN + PLOT_SIDE;
    const width = WIDTH - 2 * PLOT_SIDE;
    const xOf = t => left + (Math.min(Math.max(t, t0), t1) - t0) / (t1 - t0 || 1) * width;
    return {
      height: MODES_HEIGHT,
      draw(ctx, top) {
        for (const part of parts) drawMode(ctx, part, xOf(part.t0), xOf(part.t1), top);
      },
    };
  }

  function drawMode(ctx, {mode, block, color}, from, to, top) {
    ctx.save();
    ctx.beginPath();
    ctx.rect(from, top, Math.max(to - from - 1, 1), MODES_HEIGHT);
    ctx.clip();
    ctx.fillStyle = color;
    ctx.fillRect(from, top, to - from, MODES_HEIGHT);
    write(ctx, mode + (block ? ' · ' + block : ''), from + 5, top + 3, {size: 11, weight: 600, color: '#fff'});
    ctx.restore();
  }

  // The names of the lines: of a message also each motor or sensor, which the page shows at the pointer.
  function legendOf(keys) {
    const colors = LineColors.of(keys);
    return keys.flatMap(key => {
      const {label: name, note, ownLines, filter, isTarget: isDashed} = Series.all[key];
      const label = filter ? `${name} (${SeriesFilter.longText(filter)})` : name;
      if (!ownLines?.length) return [{color: colors[key][0], text: note ? `${label} (${note})` : label}];
      const textOf = (line, i) => `${i ? '' : label} ${line.name}`.trim();
      return ownLines.map((line, i) => ({color: colors[key][i], text: textOf(line, i), isDashed}));
    });
  }

  // Overlapping flights have lines for the values of the path, not of messages
  function overlapLegend(keys) {
    if (keys.every(key => Series.all[key].lines)) return [];
    return Overlap.loaded().map(({info, color}) => ({color, text: `${info.aircraft} (dashed)`}));
  }

  // Places the names on lines: {items: [{color, text, x, line}], lines}
  function placeLegend(items) {
    measuring.font = `400 12px ${FONT}`;
    let x = 0;
    let line = 0;
    const placed = items.map(item => {
      const width = SWATCH + 5 + measuring.measureText(item.text).width + 14;
      if (x && x + width > WIDTH) {
        x = 0;
        line++;
      }
      const place = {...item, x, line};
      x += width;
      return place;
    });
    return {items: placed, lines: items.length ? line + 1 : 0};
  }

  function legendItems({keys, kind}) {
    if (kind === Series.DISCHARGE) return figureItems();
    if (kind === Series.XY) return legendOf(keys.slice(1));
    if (kind === Series.SPECTRUM) return legendOf(keys);
    return [...legendOf(keys), ...overlapLegend(keys)];
  }

  function chartBlock(chart) {
    const heading = chart.kind ? chart.name : chart.title;
    const legend = placeLegend(legendItems(chart));
    const size = {width: WIDTH, height: chart.kind ? TALL_HEIGHT : CHART_HEIGHT, scale: SCALE};
    const canvas = document.createElement('canvas');
    Charts.drawOnPaper(canvas, chart, size);
    const legendTop = heading ? LINE + 2 : 0;
    const plotTop = legendTop + legend.lines * LINE + 2;
    return {
      height: plotTop + size.height,
      draw(ctx, top) {
        if (heading) write(ctx, heading, MARGIN, top, {size: 14, weight: 600, maxWidth: WIDTH});
        for (const item of legend.items) drawLegendItem(ctx, item, top + legendTop + item.line * LINE);
        ctx.drawImage(canvas, MARGIN, top + plotTop, size.width, size.height);
      },
    };
  }

  // The battery's figures, under the title of the discharge curve
  const figureItems = () => FlightBattery.figures().map(({name, value}) => ({text: `${name}: ${value}`}));

  function drawLegendItem(ctx, {color, text, x, isDashed}, top) {
    if (color) ctx.fillStyle = color;
    if (color && isDashed) {
      ctx.fillRect(MARGIN + x, top + 6, 4, 2);
      ctx.fillRect(MARGIN + x + 6, top + 6, 4, 2);
    } else if (color) ctx.fillRect(MARGIN + x, top + 3, SWATCH, SWATCH);
    write(ctx, text, MARGIN + x + (color ? SWATCH + 5 : 0), top + 1, {size: 12});
  }

  // ---- On images

  // The blocks on one canvas; height: of a page, or as high as they are; brand: for the footer
  function paint(blocks, {height, brand, pageText = ''} = {}) {
    const bottom = brand ? FOOTER_ROOM : MARGIN;
    const total = blocks.reduce((sum, block) => sum + block.height + GAP, MARGIN + bottom - GAP);
    const canvas = document.createElement('canvas');
    canvas.width = PAGE_WIDTH * SCALE;
    canvas.height = Math.ceil(height || total) * SCALE;
    const ctx = canvas.getContext('2d');
    ctx.scale(SCALE, SCALE);
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, PAGE_WIDTH, canvas.height);
    let top = MARGIN;
    for (const block of blocks) {
      block.draw(ctx, top);
      top += block.height + GAP;
    }
    if (brand) drawFooter(ctx, brand, canvas.height / SCALE, pageText);
    return canvas;
  }

  // A new page when a block does not fit
  function toPages(blocks, brand) {
    const pages = [[]];
    let top = MARGIN;
    for (const block of blocks) {
      if (pages.at(-1).length && top + block.height > PAGE_HEIGHT - FOOTER_ROOM) {
        pages.push([]);
        top = MARGIN;
      }
      pages.at(-1).push(block);
      top += block.height + GAP;
    }
    return pages.map((page, i) =>
      paint(page, {height: PAGE_HEIGHT, brand, pageText: `Page ${i + 1} of ${pages.length}`}));
  }

  const toPng = canvas => new Promise((resolve, reject) => {
    canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error('The image is too large.')), 'image/png');
  });

  // ---- Saving

  // The values of messages still come from the server
  async function whenRead(charts) {
    const isKeyBusy = (key, kind) =>
      kind === Series.SPECTRUM ? SpectrumChart.isBusy(key) : Series.all[key].lines != null && MessageSeries.isBusy(key);
    const isBusy = ({keys, kind}) => keys.some(key => isKeyBusy(key, kind));
    while (charts.some(isBusy)) await new Promise(resolve => setTimeout(resolve, WAIT_MS));
  }

  function fileName(what, extension) {
    const words = [D.entry.aircraft, fmtTime(D.entry.takeoff_utc), what].filter(Boolean).join(' ');
    return words.replace(/[^\p{L}\p{N}-]+/gu, '_').replace(/^_|_$/g, '') + '.' + extension;
  }

  function download(blob, name) {
    const link = document.createElement('a');
    link.href = URL.createObjectURL(blob);
    link.download = name;
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 60000);
  }

  async function saveChart(chart) {
    try {
      await whenRead([chart]);
      download(await toPng(paint([headBlock(), chartBlock(chart)])), fileName(chart.name, 'png'));
    } catch (error) {
      alert(`The chart could not be saved: ${error.message}`);
    }
  }

  async function saveAll(format) {
    const charts = Charts.allToExport();
    await whenRead(charts);
    const brand = await readBrand();
    const blocks = [headBlock(brand.logo), viewBlock(), modesBlock(), ...charts.map(chartBlock)].filter(Boolean);
    const blob = format === 'pdf' ? await PdfPages.create(toPages(blocks, brand)) : await toPng(paint(blocks, {brand}));
    download(blob, fileName('charts', format));
  }

  $('exportMenu').onclick = async event => {
    const format = event.target.closest('[data-export]')?.dataset.export;
    if (!format) return;
    $('exportMenu').hidden = true;
    $('exportBtn').disabled = true;
    try {
      await saveAll(format);
    } catch (error) {
      alert(`The charts could not be saved: ${error.message}`);
    } finally {
      $('exportBtn').disabled = false;
    }
  };

  return {saveChart};
})();
