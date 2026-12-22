import { localStorageWarning, type StorageConfig } from "../../config.ts";
import { ArtifactStore } from "../../application/storage/artifact-store.ts";
import { createStorage } from "./client.ts";
import type { StorageDriver } from "./driver.ts";
import { LocalDriver } from "./local-driver.ts";
import { S3Driver } from "./s3-driver.ts";

export type StorageBackend = {
  driver: StorageDriver;
  store: ArtifactStore;
  warnings: string[];
  close(): void;
};

export function createStorageBackend(config: StorageConfig): StorageBackend {
  if (config.driver === "local") {
    const driver = new LocalDriver(config.root);
    return {
      driver,
      store: new ArtifactStore(driver),
      warnings: [localStorageWarning(config.root)],
      close: (): void => driver.close(),
    };
  }
  const storage = createStorage(config);
  const driver = new S3Driver(storage);
  return {
    driver,
    store: new ArtifactStore(driver),
    warnings: [],
    close: (): void => storage.destroy(),
  };
}
