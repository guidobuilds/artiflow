export type Wording = {
  prefix: string;
  usageLine: string;
  invite: string;
  activate: string;
  purge: string;
  strictOptions: boolean;
};

export function artiWording(command: string, usage: string): Wording {
  return {
    prefix: `arti ${command}`,
    usageLine: `usage: arti ${usage}`,
    invite: "arti user invite",
    activate: "arti user activate",
    purge: "arti user purge",
    strictOptions: true,
  };
}

export function legacyWording(prefix: string, usageLine: string): Wording {
  return {
    prefix,
    usageLine,
    invite: "user:invite",
    activate: "user:activate",
    purge: "user:purge",
    strictOptions: false,
  };
}
