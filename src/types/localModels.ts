export interface LocalModel {
  name: string;
  /** 0 when the server does not report it. */
  sizeGb: number;
  canSee: boolean;
}

export interface LocalServer {
  isRunning: boolean;
  models: LocalModel[];
}

export interface LocalModels {
  ollama: LocalServer;
  lmStudio: LocalServer;
}
