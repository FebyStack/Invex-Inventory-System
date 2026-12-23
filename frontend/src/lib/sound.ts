let audio: AudioContext | null = null;

/** Call it in a tap: only then does a phone let the page make a sound later. */
export function wakeSound() {
  audio ||= typeof AudioContext === 'undefined' ? null : new AudioContext();
  void audio?.resume();
}

/** Two short notes: saved. */
export function playSaved() {
  if (audio?.state !== 'running') return;
  for (const [i, hz] of [660, 880].entries()) {
    const at = audio.currentTime + i * 0.1;
    const note = audio.createOscillator();
    const volume = audio.createGain();
    note.frequency.value = hz;
    volume.gain.setValueAtTime(0.15, at);
    volume.gain.exponentialRampToValueAtTime(0.001, at + 0.12);
    note.connect(volume).connect(audio.destination);
    note.start(at);
    note.stop(at + 0.12);
  }
}
