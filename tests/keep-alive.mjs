// Loaded into every test process by scripts/run-tests.mjs.
// A server drops a connection that has been idle for 5 seconds. A test on a busy machine can stall for longer than that, and its next
// request then goes out on the dropped connection and fails with ECONNRESET. Servers started by tests keep their connections instead.
import http from 'node:http';

const { listen } = http.Server.prototype;
http.Server.prototype.listen = function (...args) {
  this.keepAliveTimeout = 0;
  return listen.apply(this, args);
};
