// La clave de un servidor de empresa (docs/elegir-modelo-spec.md, 4.6): cifrada con systemd-creds por usuario, atada a
// este equipo y a esta cuenta. No pide desbloqueo (anda con el inicio de sesión automático) y no hace falta ser
// administrador: el servicio io.systemd.Credentials cifra a pedido del usuario (probado en el equipo de prueba con
// systemd 258). La clave entra y sale por la entrada y la salida estándar: nunca va en los argumentos de un proceso,
// ni a config.json, ajustes.json, los registros o el modelo. En memoria queda solo mientras corre el panel.
import { mkdirSync, writeFileSync, readFileSync, existsSync, rmSync, chmodSync } from "node:fs";
import { join } from "node:path";
import { correr } from "./util.ts";

export type Cifrador = {
  cifrar(nombre: string, valor: string): Promise<string>;
  descifrar(nombre: string, datos: string): Promise<string>;
};

/** systemd-creds --user. Sin atar a los PCR del TPM: una actualización del firmware no tiene que borrar la clave. */
export function cifradorSystemd(cmd = "systemd-creds"): Cifrador {
  return {
    async cifrar(nombre, valor) {
      const r = await correr(cmd, ["--user", "--tpm2-pcrs=", "encrypt", `--name=${nombre}`, "-", "-"], { entrada: valor, timeoutMs: 30_000 });
      if (r.codigo !== 0 || !r.salida.trim()) throw new Error(`no se pudo cifrar la clave (${limpiar(r.error, valor)})`);
      return r.salida;
    },
    async descifrar(nombre, datos) {
      const r = await correr(cmd, ["--user", "decrypt", `--name=${nombre}`, "-", "-"], { entrada: datos, timeoutMs: 30_000 });
      if (r.codigo !== 0) throw new Error(`no se pudo leer la clave guardada (${r.error.trim().split("\n")[0].slice(0, 160)})`);
      return r.salida;
    },
  };
}

/** Ningún texto que se muestre o se anote lleva la clave: se tapa donde aparezca (un servidor podría repetirla en un
 *  error). */
export function limpiar(texto: string, clave?: string): string {
  let t = String(texto ?? "").trim().split("\n")[0].slice(0, 300);
  if (clave && clave.length >= 4) t = t.split(clave).join("••••");
  return t;
}

export class Claves {
  private dir: string;
  private cifrador: Cifrador;
  private memoria = new Map<string, string>();

  constructor(dir: string, cifrador: Cifrador = cifradorSystemd()) {
    this.dir = dir;
    this.cifrador = cifrador;
  }

  private ruta(id: string): string {
    if (!/^[a-z0-9-]{1,40}$/.test(id)) throw new Error("identificador de servidor no válido");
    return join(this.dir, `${id}.cred`);
  }

  private nombre(id: string): string {
    return `nexos-servidor-${id}`;
  }

  existe(id: string): boolean {
    return existsSync(this.ruta(id));
  }

  async guardar(id: string, valor: string): Promise<void> {
    if (!valor) throw new Error("la clave está vacía");
    const datos = await this.cifrador.cifrar(this.nombre(id), valor);
    mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    chmodSync(this.dir, 0o700);
    writeFileSync(this.ruta(id), datos, { mode: 0o600 });
    chmodSync(this.ruta(id), 0o600);
    this.memoria.set(id, valor);
  }

  /** La clave para un pedido. Descifrar tarda ~2 s con el TPM: se hace una vez por arranque del panel. */
  async leer(id: string): Promise<string | undefined> {
    if (this.memoria.has(id)) return this.memoria.get(id);
    if (!this.existe(id)) return undefined;
    const valor = await this.cifrador.descifrar(this.nombre(id), readFileSync(this.ruta(id), "utf8"));
    this.memoria.set(id, valor);
    return valor;
  }

  borrar(id: string): void {
    this.memoria.delete(id);
    rmSync(this.ruta(id), { force: true });
  }
}
