import { Worker } from 'node:worker_threads';

const TIMEOUT = 45_000;
// The image library never gives back all its memory, so the thread is replaced now and then.
const JOBS_PER_THREAD = 60;
let worker = null;
let nextId = 0;
let jobs = 0;
let queue = Promise.resolve();
const waiting = new Map();

function stop(reason) {
  worker?.terminate();
  worker = null;
  for (const { reject } of waiting.values()) reject(reason);
  waiting.clear();
}

function getWorker() {
  if (worker) return worker;
  const started = new Worker(new URL('./worker.js', import.meta.url));
  started.on('message', ({ id, lines, error }) => {
    const job = waiting.get(id);
    waiting.delete(id);
    if (error) job?.reject(new Error(error));
    else job?.resolve(lines);
  });
  started.on('error', (error) => worker === started && stop(error));
  // After the listeners, because adding one makes the thread keep the process alive again.
  started.unref();
  worker = started;
  return started;
}

/** Text lines found in a photo. One photo is read at a time: the model already uses every core. */
export function readText(photo, { area, enhance = false } = {}) {
  const run = () => new Promise((resolve, reject) => {
    if (++jobs > JOBS_PER_THREAD) {
      stop(new Error('The reader was restarted.'));
      jobs = 1;
    }
    const id = ++nextId;
    const timer = setTimeout(() => stop(new Error('Reading the photo took too long.')), TIMEOUT);
    const settle = (done) => (value) => { clearTimeout(timer); done(value); };
    waiting.set(id, { resolve: settle(resolve), reject: settle(reject) });
    getWorker().postMessage({ id, photo, area, enhance });
  });
  const result = queue.then(run);
  queue = result.catch(() => {});
  return result;
}
