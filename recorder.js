// Microphone → 16 kHz mono, in pieces of 100 ms. The input rate is the device's own (usually 48 kHz).
class Recorder extends AudioWorkletProcessor {
  constructor() {
    super();
    this.step = sampleRate / 16000;
    this.at = 0;        // position of the next output sample, in input samples from the start of the block
    this.a = this.b = this.last = 0;
    this.out = [];
  }
  process([[input]]) {
    if (!input) return true;
    const smooth = this.step >= 2;  // a 3-sample average against aliasing
    for (let i = 0; i < input.length; i++) {
      const x = smooth ? (this.a + this.b + input[i]) / 3 : input[i];
      this.a = this.b; this.b = input[i];
      while (this.at <= i) { const f = this.at - (i - 1); this.out.push(this.last + (x - this.last) * f); this.at += this.step; }
      this.last = x;
    }
    this.at -= input.length;
    if (this.out.length >= 1600) {
      const pcm = Float32Array.from(this.out);
      this.out = [];
      this.port.postMessage(pcm, [pcm.buffer]);
    }
    return true;
  }
}
registerProcessor("recorder", Recorder);
