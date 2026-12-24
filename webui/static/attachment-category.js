// The category suggested for a file from its name.
window.AttachmentCategory = (() => {
  const GUESSES = [
    [/notam|permit|permission|approval|toestemming|vergunning|risk|sora|briefing|flight[ _-]?plan|\.(kml|kmz|gpx)$/i,
      'Preparation & permits'],
    [/report|analysis|analyse|plot/i, 'Analysis'],
    [/\.(jpe?g|png|gif|heic|webp|tiff?|mp4|mov|avi|mkv|m4v|insv|360)$/i, 'Media'],
    [/\.(csv|tsv|mat|h5|hdf5|ulg|tlog|bin|bfl|bbl|log|data|json|npz|parquet)$/i, 'Data'],
    [/\.(txt|md|rtf)$/i, 'Notes'],
    [/\.(zip|7z|tar|gz|tgz|rar)$/i, 'Archive'],
  ];

  function guessFor(name) {
    const hit = GUESSES.find(([pattern]) => pattern.test(name));
    return hit ? hit[1] : null;
  }

  // The category for all these files: only when every name points to the same one and it is in the configured list,
  // else ''
  function suggest(names, categories) {
    const guesses = new Set(names.map(guessFor));
    const guess = guesses.size === 1 ? [...guesses][0] : null;
    if (!guess) return '';
    return categories.find(name => name.toLowerCase() === guess.toLowerCase()) || '';
  }

  return {suggest};
})();
