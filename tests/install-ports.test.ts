// Choosing a loopback port: the last one if it is free, else the first free one in the range.
import assert from "node:assert/strict";
import net from "node:net";
import test from "node:test";

import { choosePort, loopbackPortIsFree, NoFreePortError } from "../src/install/ports";

const busy = (...ports: number[]) => async (port: number) => !ports.includes(port);

test("ports: the preferred port is kept when it is free", async () => {
  assert.equal(await choosePort({ preferred: 9000, first: 9100, last: 9110 }, busy()), 9000);
});

test("ports: a taken preferred port gives the first free one in the range", async () => {
  assert.equal(await choosePort({ preferred: 9000, first: 9100, last: 9110 }, busy(9000, 9100, 9101)), 9102);
});

test("ports: with no preference the range is walked from its start", async () => {
  assert.equal(await choosePort({ first: 54400, last: 54410 }, busy(54400)), 54401);
});

test("ports: a port to avoid is never chosen, even as the preferred one", async () => {
  assert.equal(await choosePort({ preferred: 9000, first: 9100, last: 9102, avoid: [9000, 9100] }, busy()), 9101);
});

test("ports: a range with nothing free says so", async () => {
  await assert.rejects(choosePort({ first: 1, last: 3 }, busy(1, 2, 3)), NoFreePortError);
});

test("ports: the real probe sees a port someone is listening on as taken, and a closed one as free", async () => {
  const holder = net.createServer();
  await new Promise<void>((resolve) => holder.listen(0, "127.0.0.1", resolve));
  const port = (holder.address() as net.AddressInfo).port;
  try {
    assert.equal(await loopbackPortIsFree(port), false);
  } finally {
    await new Promise((resolve) => holder.close(resolve));
  }
  assert.equal(await loopbackPortIsFree(port), true);
});
