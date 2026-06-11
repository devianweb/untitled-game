import * as THREE from "three";
import Player from "./Player";
import Controls from "./Controls";
import { InputMessage, ServerMessage } from "../types";
import {
  handleAuthoritativeUpdate,
  handlePositionUpdate,
} from "../utils/ws-utils";
import Mouse from "./Mouse";
import Camera from "./Camera";

export default class Game {
  // threejs
  renderer: THREE.WebGLRenderer;
  scene: THREE.Scene;

  // game
  gameid: string | null = null;
  userId: string;
  player1: Player;
  players: Map<string, Player>;
  controls: Controls;
  mouse: Mouse;
  camera: Camera;
  lastUpdate = performance.now();
  lastRender = performance.now();
  timestep = 1000 / 60;

  // networking
  ws: WebSocket | null = null;
  tick = 0;
  seqId = 0;
  sendFinalInputTick = false;
  messages: ServerMessage[] = [];

  // ui
  // coordinates
  coordinates = document.getElementById("coordinates") as HTMLDivElement;
  mouseCoordinates = document.getElementById(
    "mouse-coordinates",
  ) as HTMLDivElement;

  //status
  status = document.getElementById("status") as HTMLDivElement;

  constructor(
    renderer: THREE.WebGLRenderer,
    scene: THREE.Scene,
    userId: string,
    player1: Player,
    players: Map<string, Player>,
    controls: Controls,
    mouse: Mouse,
    camera: Camera,
  ) {
    this.renderer = renderer;
    this.scene = scene;
    this.userId = userId;
    this.player1 = player1;
    this.players = players;
    this.controls = controls;
    this.mouse = mouse;
    this.camera = camera;
  }

  start = (gameId: string) => {
    this.gameid = gameId;
    this.renderer.setSize(window.innerWidth, window.innerHeight);

    this.camera.updateCameraSize();
    this.createBackground();
    this.ws = this.setupWebSocketHandlers(gameId);

    requestAnimationFrame(this.gameLoop);
    this.renderer.setAnimationLoop(this.renderLoop);
  };

  gameLoop = () => {
    const now = performance.now();
    let dt = now - this.lastUpdate;
    const MAX_UPDATES = 5;
    let updates = 0;

    while (dt >= this.timestep && updates < MAX_UPDATES) {
      // console.log(json);
      this.messages.forEach((json) => {
        if (json.type === "POSITION") {
          handlePositionUpdate(json, this.players, this.scene);
        } else if (json.type === "AUTHORITATIVE") {
          handleAuthoritativeUpdate(
            json,
            this.players,
            this.scene,
            this.userId,
          );
        }
      });
      while (this.messages.length > 0) this.messages.pop();

      this.player1.updatePlayerPosition();
      this.mouse.updateWorldPoint();
      this.camera.updateCameraPosition(this.player1);
      this.updateServer();

      dt -= this.timestep;
      this.lastUpdate += this.timestep;
      updates++;
      if (this.tick % 600 === 0) {
        console.log(this.players);
        console.log(this.camera);
      }

      this.coordinates.textContent = `${this.player1.position.x.toFixed(
        2,
      )}, ${this.player1.position.y.toFixed(2)}`;
      this.mouseCoordinates.textContent = `${this.mouse.worldPoint.x.toFixed(
        2,
      )}, ${this.mouse.worldPoint.y.toFixed(2)}`;

      this.tick++;
    }

    // If the cap was hit, reset lastUpdate to now to discard the accumulated
    // debt and avoid a catch-up spiral on the next frame.
    if (updates === MAX_UPDATES) {
      this.lastUpdate = performance.now();
    }

    requestAnimationFrame(this.gameLoop);
  };

  renderLoop = (timestamp: number) => {
    const deltaTime = (timestamp - this.lastRender) / 1000;
    this.lastRender = timestamp;
    // Rate of 20 gives ~0.28 at 60fps, but stays consistent at any frame rate
    const lerpFactor = 1 - Math.exp(-20 * deltaTime);
    // Render 100ms behind real-time so there are always two snapshots to interpolate between
    const renderTime = performance.now() - 100;

    this.players.forEach((p) => {
      if (p.controls === null) {
        // Remote player: interpolate between buffered position snapshots
        const interpolated = p.getInterpolatedPosition(renderTime);
        if (interpolated) {
          p.mesh.position.lerp(interpolated, lerpFactor);
        }
      } else {
        // Decay the reconciliation offset so small corrections blend out smoothly
        p.reconciliationOffset.multiplyScalar(Math.exp(-15 * deltaTime));
        // Visual target = corrected position + remaining offset (starts at old pos, fades to new)
        const visualTarget = p.position.clone().add(p.reconciliationOffset);
        p.mesh.position.lerp(visualTarget, lerpFactor);
      }
    });

    this.renderer.render(this.scene, this.camera.camera);
  };

  updateServer = () => {
    if (this.ws !== null && this.ws.readyState === WebSocket.OPEN) {
      if (
        this.controls.inputs.up ||
        this.controls.inputs.down ||
        this.controls.inputs.left ||
        this.controls.inputs.right ||
        this.sendFinalInputTick
      ) {
        this.sendFinalInputTick = true;
        const message: InputMessage = {
          userId: this.userId,
          type: "INPUT",
          seqId: this.seqId,
          payload: this.controls.inputs,
        };
        this.ws.send(JSON.stringify(message));
        this.controls.updateHistory(this.seqId);
        this.seqId++;
        if (
          !this.controls.inputs.up &&
          !this.controls.inputs.down &&
          !this.controls.inputs.left &&
          !this.controls.inputs.right
        )
          this.sendFinalInputTick = false;
      }
    }
  };

  createBackground = () => {
    // background
    const geometry = new THREE.BufferGeometry();
    const vertices: number[] = [];

    for (let i = 0; i < 10000; i++) {
      vertices.push(THREE.MathUtils.randFloatSpread(100));
      vertices.push(THREE.MathUtils.randFloatSpread(100));
      vertices.push(-1);
    }

    geometry.setAttribute(
      "position",
      new THREE.Float32BufferAttribute(vertices, 3),
    );

    const particles = new THREE.Points(
      geometry,
      new THREE.PointsMaterial({ color: 0x888888 }),
    );
    this.scene.add(particles);
  };

  setupWebSocketHandlers = (gameId: string): WebSocket => {
    // WebSockets
    // Connect to the WebSocket server
    const ws = new WebSocket(
      `wss://semiglazed-too-kimberlie.ngrok-free.dev/ws/games/${gameId}?userId=${this.userId}`,
    );

    ws.onopen = () => {
      console.log("WebSocket connection established");
      this.updateWebsocketStatusText("Connected to server", "green");
    };

    ws.onerror = (error: Event) => {
      console.log("WebSocket error");
      // WebSocket error is broadly typed; narrow if needed later
      this.updateWebsocketStatusText("Error", "red");
      console.error(error);
    };

    ws.onclose = () => {
      console.log("WebSocket connection closed");
      this.updateWebsocketStatusText("Disconnected from server", "red");
    };

    ws.onmessage = (event: MessageEvent<string>) => {
      try {
        const json: ServerMessage = JSON.parse(event.data);
        // console.log(json);
        this.messages.push(json);
      } catch (e) {
        console.warn("Received malformed message", e);
      }
    };

    return ws;
  };

  private updateWebsocketStatusText = (
    message: string,
    color: "green" | "red" | "yellow",
  ) => {
    this.status.textContent = message;
    this.status.classList.remove(
      "text-green-500",
      "text-red-500",
      "text-yellow-500",
    );
    this.status.classList.add(`text-${color}-500`);
  };
}
