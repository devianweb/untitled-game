import * as THREE from "three";
import Controls from "./Controls";
import { ControlInputs, PlayerConstructorOptions } from "../types";
import Pointer from "./Pointer";

export default class Player {
  position: THREE.Vector3 = new THREE.Vector3();
  velocity: THREE.Vector3 = new THREE.Vector3();

  maxV: number = 0.1;
  acceleration: number = this.maxV * 0.1;
  deceleration: number = this.maxV * 0.025;

  mesh: THREE.Mesh;
  controls: Controls | null;
  positionBuffer: Array<{
    position: THREE.Vector3;
    velocity: THREE.Vector3;
    t: number;
  }> = [];
  reconciliationOffset: THREE.Vector3 = new THREE.Vector3();
  private readonly BUFFER_SIZE = 20;
  private readonly RECONCILE_SNAP_THRESHOLD = 0.5;

  constructor({
    materialColor = 0x00ff00,
    controls = null,
  }: PlayerConstructorOptions = {}) {
    this.controls = controls;

    const geometry = new THREE.CircleGeometry(0.1, 64);
    const material = new THREE.MeshBasicMaterial({ color: materialColor });
    this.mesh = new THREE.Mesh(geometry, material);
  }

  reconcile = (
    serverSeqId: number,
    player: {
      position: { x: number; y: number };
      velocity: { x: number; y: number };
    },
  ): void => {
    if (!this.controls) return;

    const serverPos = new THREE.Vector3(
      player.position.x,
      player.position.y,
      0,
    );
    const serverVel = new THREE.Vector3(
      player.velocity.x,
      player.velocity.y,
      0,
    );

    for (let i = 0; i < this.controls.history.length; i++) {
      const entry = this.controls.history[i];
      const inputs = entry.inputs;
      if (entry.seqId > serverSeqId) {
        const { newPosition, newVelocity } = this.calculateNewPosition(
          serverPos,
          serverVel,
          inputs,
        );
        serverPos.copy(newPosition);
        serverVel.copy(newVelocity);
      }
    }
    const error = serverPos.distanceTo(this.position);
    if (error > 0 && error < this.RECONCILE_SNAP_THRESHOLD) {
      // Small correction: store the visual offset so the mesh doesn't snap.
      // The render loop will decay this toward zero over time.
      this.reconciliationOffset.copy(this.position).sub(serverPos);
    } else {
      // Large error or exact match: snap immediately and clear any pending offset.
      this.reconciliationOffset.set(0, 0, 0);
    }

    this.position.copy(serverPos);
    this.velocity.copy(serverVel);

    this.controls.history = this.controls.history.filter(
      (h) => h.seqId > serverSeqId,
    );
  };

  updatePlayerPosition = (): void => {
    if (!this.controls) return;

    const { newPosition, newVelocity } = this.calculateNewPosition(
      this.position,
      this.velocity,
      this.controls.inputs,
    );

    this.position.copy(newPosition);
    this.velocity.copy(newVelocity);
  };

  calculateNewPosition = (
    currentPosition: THREE.Vector3,
    currentVelocity: THREE.Vector3,
    inputs: ControlInputs,
  ): { newPosition: THREE.Vector3; newVelocity: THREE.Vector3 } => {
    const tempPos = currentPosition.clone();
    const tempVel = currentVelocity.clone();

    // Build input direction vector
    const dir = new THREE.Vector3(
      (inputs.right ? 1 : 0) - (inputs.left ? 1 : 0),
      (inputs.up ? 1 : 0) - (inputs.down ? 1 : 0),
      0,
    );

    // Apply acceleration along normalized direction
    if (dir.lengthSq() > 0) {
      dir.normalize().multiplyScalar(this.acceleration);
      tempVel.add(dir);
    }

    // Friction + Deadzone
    if (dir.lengthSq() === 0 && tempVel.lengthSq() > 0) {
      const speed = tempVel.length();
      const newSpeed = speed - this.deceleration;
      if (newSpeed <= 0.005) {
        console.log("Setting velocity to zero due to deadzone");
        tempVel.set(0, 0, 0);
      } else {
        tempVel.multiplyScalar(newSpeed / speed);
      }
    }

    // Clamp Velocity
    if (tempVel.length() > this.maxV) {
      tempVel.multiplyScalar(this.maxV / tempVel.length());
    }

    tempPos.add(tempVel);

    return { newPosition: tempPos, newVelocity: tempVel };
  };

  pushPositionSnapshot = (
    x: number,
    y: number,
    vx: number,
    vy: number,
  ): void => {
    this.positionBuffer.push({
      position: new THREE.Vector3(x, y, 0),
      velocity: new THREE.Vector3(vx, vy, 0),
      t: performance.now(),
    });
    if (this.positionBuffer.length > this.BUFFER_SIZE) {
      this.positionBuffer.shift();
    }
  };

  getInterpolatedPosition = (targetTime: number): THREE.Vector3 | null => {
    const buf = this.positionBuffer;
    if (buf.length === 0) return null;
    if (buf.length === 1) return buf[0].position.clone();

    // Before the oldest snapshot — return oldest
    if (targetTime <= buf[0].t) return buf[0].position.clone();

    // After the newest snapshot — extrapolate using last known velocity
    // Velocity is in units/tick at 60Hz, so multiply by dt_seconds * 60
    const last = buf[buf.length - 1];
    if (targetTime >= last.t) {
      const dt = (targetTime - last.t) / 1000;
      return last.position.clone().addScaledVector(last.velocity, dt * 60);
    }

    // Find the two snapshots that bracket targetTime and interpolate
    for (let i = buf.length - 1; i > 0; i--) {
      const older = buf[i - 1];
      const newer = buf[i];
      if (older.t <= targetTime && targetTime < newer.t) {
        const alpha = (targetTime - older.t) / (newer.t - older.t);
        return older.position.clone().lerp(newer.position, alpha);
      }
    }

    return buf[0].position.clone();
  };
}
