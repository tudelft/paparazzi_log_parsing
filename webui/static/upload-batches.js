// Which files belong together, and which logs go in one request. A log is a list of {file, path} (upload-files.js): a
// Paparazzi pair, or one zip or single-file log.
window.UploadBatches = (() => {
  const LOGS_PER_BATCH = 20;
  const MAX_BATCH_BYTES = 64 * 1024 * 1024;
  const ZIP = /\.zip$/i;
  const SINGLE_FILE_LOG = /\.(ulg|bin|tlog|bfl|bbl)$/i;
  const HIDDEN_OR_SYSTEM = /(^|\/)(\.|Thumbs\.db$|desktop\.ini$)/i;

  const kindOf = ({path}) => path.match(/\.(data|log)$/i)?.[1].toLowerCase();

  // A .data and a .log left alone whose names differ only in capitals (One.data, one.log) become a pair, unless more
  // files have that name. The server pairs exact names, so the .log is sent under the name of the .data
  function pairOtherCase(logs) {
    const aloneByName = new Map();
    for (const [pairPath, log] of logs) {
      const nameStart = pairPath.lastIndexOf('/') + 1;
      const key = pairPath.slice(0, nameStart) + pairPath.slice(nameStart).toLowerCase();
      if (!aloneByName.has(key)) aloneByName.set(key, []);
      aloneByName.get(key).push({pairPath, log});
    }
    for (const sameName of aloneByName.values()) {
      const dataFile = sameName.find(({log}) => log.length === 1 && kindOf(log[0]) === 'data');
      const logFile = sameName.find(({log}) => log.length === 1 && kindOf(log[0]) === 'log');
      if (sameName.length !== 2 || !dataFile || !logFile) continue;
      const [{file, path}] = logFile.log;
      dataFile.log.push({file, path: dataFile.pairPath + path.slice(-'.log'.length)});
      logs.delete(logFile.pairPath);
    }
  }

  // Paparazzi .data and .log files are paired by folder and name. others: the files that are not logs, without hidden
  // and system files
  function group(items) {
    const logs = new Map();  // by path; of a pair without .data or .log
    const others = [];
    for (const item of items) {
      const {file, path} = item;
      if (ZIP.test(path) || SINGLE_FILE_LOG.test(path)) {
        logs.set(path, [item]);
        continue;
      }
      const pairPath = path.match(/^(.*)\.(data|log)$/i)?.[1];
      if (pairPath === undefined) {
        if (!HIDDEN_OR_SYSTEM.test(path)) others.push(file);
        continue;
      }
      if (!logs.has(pairPath)) logs.set(pairPath, []);
      logs.get(pairPath).push(item);
    }
    pairOtherCase(logs);
    return {logs: [...logs.values()], others};
  }

  // A .log on its own is sent too; the server knows whether it can be used
  function isComplete(log) {
    const has = pattern => log.some(({path}) => pattern.test(path));
    if (log.length === 1 && (has(ZIP) || has(SINGLE_FILE_LOG) || has(/\.log$/i))) return true;
    return has(/\.data$/i) && has(/\.log$/i);
  }

  // In name order (LOG00015 before LOG00018), so the logs and their flights are numbered roughly in that order
  function sort(logs) {
    const options = {numeric: true, sensitivity: 'base'};
    return logs.sort(([first], [second]) => first.path.localeCompare(second.path, undefined, options));
  }

  // A zip gets a batch of its own
  function split(logs) {
    const batches = [];
    let batch = [], batchBytes = 0;
    function finishBatch() {
      if (batch.length) batches.push(batch);
      batch = [];
      batchBytes = 0;
    }
    for (const log of logs) {
      if (log.length === 1 && ZIP.test(log[0].path)) {
        finishBatch();
        batches.push([log]);
        continue;
      }
      const logBytes = log.reduce((sum, {file}) => sum + file.size, 0);
      if (batch.length >= LOGS_PER_BATCH || batchBytes + logBytes > MAX_BATCH_BYTES) finishBatch();
      batch.push(log);
      batchBytes += logBytes;
    }
    finishBatch();
    return batches;
  }

  return {group, isComplete, sort, split};
})();
