declare module "*.js" {
  const value: any;
  export = value;
}
declare module "../../../../gravitu-engine/camera-rig.ts" {
  export function createCameraRig(camera: any): { poseAt(t: number): any };
}
declare module "./templates/porcentagem/world.ts" {
  export function createWorld(canvas: HTMLCanvasElement): {
    renderAt(t: number, vars?: any, pose?: any): void;
    ready: Promise<any>;
  };
}
