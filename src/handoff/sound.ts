import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const RATE = 22_050;

/** Two short high beeps then a pause: Nibble's own alarm sound, about 0.6 seconds. */
const TONES: { hz: number; ms: number }[] = [
  { hz: 1_320, ms: 160 },
  { hz: 0, ms: 60 },
  { hz: 1_760, ms: 220 },
  { hz: 0, ms: 160 },
];

/** Builds the alarm as a 16-bit mono WAV file in memory. */
export function alarmWav(): Buffer {
  const samples: number[] = [];
  for (const tone of TONES) {
    const count = Math.round((RATE * tone.ms) / 1_000);
    for (let i = 0; i < count; i++) {
      if (tone.hz === 0) {
        samples.push(0);
        continue;
      }
      // A softened square wave is loud and cuts through other noise. Short fades avoid clicks.
      const fade = Math.min(1, i / 200, (count - i) / 200);
      const wave = Math.sin((2 * Math.PI * tone.hz * i) / RATE);
      samples.push(Math.round(Math.tanh(wave * 4) * 0.9 * fade * 32_767));
    }
  }
  const data = samples.length * 2;
  const wav = Buffer.alloc(44 + data);
  wav.write("RIFF", 0, "ascii");
  wav.writeUInt32LE(36 + data, 4);
  wav.write("WAVE", 8, "ascii");
  wav.write("fmt ", 12, "ascii");
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20); // PCM
  wav.writeUInt16LE(1, 22); // mono
  wav.writeUInt32LE(RATE, 24);
  wav.writeUInt32LE(RATE * 2, 28);
  wav.writeUInt16LE(2, 32);
  wav.writeUInt16LE(16, 34);
  wav.write("data", 36, "ascii");
  wav.writeUInt32LE(data, 40);
  for (const [index, sample] of samples.entries()) wav.writeInt16LE(sample, 44 + index * 2);
  return wav;
}

/** Writes the sound once, in a new private temporary directory, and returns its path. */
export function soundFile(): () => Promise<string> {
  let path: Promise<string> | undefined;
  return () => {
    path ??= (async () => {
      const directory = await mkdtemp(join(tmpdir(), "nibble-alarm-"));
      const file = join(directory, "alarm.wav");
      await writeFile(file, alarmWav(), { mode: 0o600, flag: "wx" });
      return file;
    })().catch((error: unknown) => {
      path = undefined;
      throw error;
    });
    return path;
  };
}
