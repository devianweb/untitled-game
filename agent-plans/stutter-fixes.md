# Stutter Fix Plan

Analysis of the key causes of stuttering when running the game over the internet, in order of impact.

---

## Root Causes

### 🔴 1. Server busy-spin loop

In `GameInstance.java`, the `run()` method spins in a tight `while(running)` loop with **no sleep**. When no tick is due, it immediately re-checks the clock. This burns 100% of a CPU core constantly, causing the OS scheduler to interrupt it erratically and introducing **jitter directly into your tick timing**. Every downstream effect (position updates, broadcasts) inherits this jitter.

**Fix:** After the inner `while (dt >= timeStep)` loop, calculate how long until the next tick and use `LockSupport.parkNanos()` to yield the thread.

---

### 🔴 2. Active `console.log` on every position message

In `ws-utils.ts`, `handlePositionUpdate` calls `console.log(json)` on every message received. At 60Hz with other players moving, this fires **60 times/second**, stalling the JS main thread and directly causing frame drops.

**Fix:** Remove it (it was already commented out in `onmessage` — this one was missed).

---

### 🟠 3. No interpolation buffer for remote players

When a position update arrives for another player, their `position` is set directly in `ws-utils.ts`. Network jitter means these updates arrive at irregular intervals, so the player jumps to a new position suddenly rather than moving smoothly. The 0.3 lerp in `renderLoop` helps but isn't sufficient — it only smooths the _visual_ mesh, not the logical target.

**Fix:** Buffer the last two received states per remote player with timestamps, then interpolate between them in the render loop at a slight time delay (e.g. 100ms behind), giving you a smooth path regardless of jitter.

---

### 🟠 4. Frame-rate-dependent lerp factor

In `Game.ts`, the render loop does `p.mesh.position.lerp(p.position, 0.3)`. This factor runs once per display frame, so at 144Hz the mesh reaches its target ~3x faster than at 48Hz. This makes smoothing inconsistent across machines and refresh rates.

**Fix:** Make the lerp factor time-based: `1 - Math.exp(-rate * deltaTime)`.

---

### 🟡 5. Local player snaps on reconciliation

When an `AUTHORITATIVE` message arrives, `player.reconcile()` calls `this.position.copy(serverPos)` in `Player.ts`, instantly teleporting the player if there's any divergence. Authoritative messages arrive every ~100ms, and each one can cause a visible snap.

**Fix:** After reconciliation, if the error is small (below some threshold), smoothly blend toward the corrected position over a few frames rather than teleporting.

---

### 🟡 6. No cap on catch-up iterations (spiral of death)

The `gameLoop` in `Game.ts` has no upper bound on how many physics ticks it runs per frame. If the tab is backgrounded briefly, it will run dozens of ticks in one frame on return, causing a stutter spike.

**Fix:** Add a `MAX_UPDATES` cap (e.g. 5) to break out of the inner loop and reset `lastUpdate` to avoid catch-up spirals.

---

### 🟡 7. Position broadcasts at 60Hz per player

`GameInstance.java` calls `ifMovingSendPositionUpdates()` every single tick. Over the internet, flooding clients with 60 position packets/sec per player creates **bufferbloat** — packets queue up in network buffers and are delivered in bursts rather than evenly, which is a direct cause of choppy movement.

**Fix:** Throttle position broadcasts to ~20Hz (every 3 ticks). Clients can extrapolate forward using the velocity they already receive.

---

## Priority Order for Implementation

| Priority | Change                                         | Expected Impact                         |
| -------- | ---------------------------------------------- | --------------------------------------- |
| 1        | Remove `console.log` in `handlePositionUpdate` | Immediate framerate recovery            |
| 2        | Fix server spin-loop with `parkNanos` sleep    | Reduces server jitter at the source     |
| 3        | Throttle position broadcasts to ~20Hz          | Reduces network bufferbloat             |
| 4        | Add client game loop iteration cap             | Prevents stutter spikes after tab focus |
| 5        | Time-based render lerp factor                  | Consistent smoothing across frame rates |
| 6        | Entity interpolation buffer for remote players | Smooth remote player movement           |
| 7        | Smooth local reconciliation blending           | Removes local player micro-snaps        |
