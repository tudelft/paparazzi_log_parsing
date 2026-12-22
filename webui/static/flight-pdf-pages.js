// A PDF file of A4 pages that are one image each, without a library. PdfPages.create(canvases) gives the Blob.
window.PdfPages = (() => {
  const A4_WIDTH = 595.28;  // in points of 1/72 inch
  const A4_HEIGHT = 841.89;
  const FIRST_PAGE = 3;  // object number, after the catalog and the list of pages
  const OBJECTS_PER_PAGE = 3;  // the page, what it draws, the image

  const ENCODER = new TextEncoder();

  // The colours of the canvas as deflated RGB: lossless, so lines and text stay sharp
  async function imageBytes(canvas) {
    const {data} = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height);
    const rgb = new Uint8Array(data.length / 4 * 3);
    for (let from = 0, to = 0; from < data.length; from += 4) {
      rgb[to++] = data[from];
      rgb[to++] = data[from + 1];
      rgb[to++] = data[from + 2];
    }
    const deflated = new Blob([rgb]).stream().pipeThrough(new CompressionStream('deflate'));
    return new Uint8Array(await new Response(deflated).arrayBuffer());
  }

  // The three objects of a page, each a list of texts and bytes
  async function pageObjects(canvas, number) {
    const bytes = await imageBytes(canvas);
    const height = A4_WIDTH * canvas.height / canvas.width;
    const drawing = `q ${A4_WIDTH} 0 0 ${height.toFixed(2)} 0 ${(A4_HEIGHT - height).toFixed(2)} cm /Image Do Q`;
    return [
      [`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${A4_WIDTH} ${A4_HEIGHT}] /Contents ${number + 1} 0 R `
        + `/Resources << /XObject << /Image ${number + 2} 0 R >> >> >>`],
      [`<< /Length ${drawing.length} >>\nstream\n${drawing}\nendstream`],
      [`<< /Type /XObject /Subtype /Image /Width ${canvas.width} /Height ${canvas.height} /ColorSpace /DeviceRGB `
        + `/BitsPerComponent 8 /Filter /FlateDecode /Length ${bytes.length} >>\nstream\n`, bytes, '\nendstream'],
    ];
  }

  async function create(canvases) {
    const pageNumbers = canvases.map((_, i) => FIRST_PAGE + i * OBJECTS_PER_PAGE);
    const objects = [
      ['<< /Type /Catalog /Pages 2 0 R >>'],
      [`<< /Type /Pages /Count ${canvases.length} /Kids [${pageNumbers.map(n => `${n} 0 R`).join(' ')}] >>`],
    ];
    for (const [i, canvas] of canvases.entries()) objects.push(...await pageObjects(canvas, pageNumbers[i]));
    return toBlob(objects);
  }

  // The file: the objects, then a table of where each one starts
  function toBlob(objects) {
    const parts = [];
    const starts = [];
    let length = 0;
    const write = part => {
      const bytes = typeof part === 'string' ? ENCODER.encode(part) : part;
      parts.push(bytes);
      length += bytes.length;
    };
    write('%PDF-1.4\n');
    objects.forEach((object, i) => {
      starts.push(length);
      write(`${i + 1} 0 obj\n`);
      object.forEach(write);
      write('\nendobj\n');
    });
    const tableStart = length;
    const rows = starts.map(start => `${String(start).padStart(10, '0')} 00000 n \n`);
    write(`xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${rows.join('')}`);
    write(`trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${tableStart}\n%%EOF\n`);
    return new Blob(parts, {type: 'application/pdf'});
  }

  return {create};
})();
