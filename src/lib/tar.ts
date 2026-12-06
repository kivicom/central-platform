export type TarFile = { name: string; content: string; mode?: number };

/** Мінімальний ustar для кількох невеликих текстових файлів з короткими іменами. */
export function tar(files: TarFile[], mtime = Math.floor(Date.now() / 1000)): Buffer {
  const octal = (value: number, width: number) => `${value.toString(8).padStart(width - 1, "0")}\0`;
  const blocks = files.flatMap(({ name, content, mode = 0o644 }) => {
    if (Buffer.byteLength(name) > 100) throw new Error(`задовге ім'я файла: ${name}`);
    const body = Buffer.from(content);
    const header = Buffer.alloc(512);
    header.write(name, 0);
    header.write(octal(mode, 8), 100);
    header.write(octal(0, 8), 108);
    header.write(octal(0, 8), 116);
    header.write(octal(body.length, 12), 124);
    header.write(octal(mtime, 12), 136);
    // Під час підрахунку поле checksum складається з пробілів.
    header.write("        ", 148);
    header.write("0", 156);
    header.write("ustar\u000000", 257);
    header.write(`${header.reduce((sum, byte) => sum + byte, 0).toString(8).padStart(6, "0")}\0 `, 148);
    return [header, body, Buffer.alloc((512 - (body.length % 512)) % 512)];
  });
  return Buffer.concat([...blocks, Buffer.alloc(1024)]);
}
