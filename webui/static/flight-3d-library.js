// Loads three.js on first use, for the 3D view and the 360° videos (media-sphere.js).
window.ThreeLibrary = (() => {
  const VERSION_URL = 'https://unpkg.com/three@0.147.0/';
  let loading = null;

  // A file of the library, by its path in it
  function loadFile(path) {
    return new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = VERSION_URL + path;
      script.onload = resolve;
      script.onerror = reject;
      document.head.append(script);
    });
  }

  async function loadAll() {
    if (!window.THREE) await loadFile('build/three.min.js');
    await loadFile('examples/js/controls/OrbitControls.js');
  }

  // Once; after a failure the next call tries again
  function load() {
    loading ||= loadAll().catch(error => {
      loading = null;
      throw error;
    });
    return loading;
  }

  return {load, loadFile};
})();
