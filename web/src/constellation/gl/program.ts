/** The little WebGL2 plumbing the map needs: programs with typed uniforms, and streaming buffers. */

function compile(gl: WebGL2RenderingContext, type: number, source: string): WebGLShader {
  const shader = gl.createShader(type)!;
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS) && !gl.isContextLost()) {
    const log = gl.getShaderInfoLog(shader);
    throw new Error(`shader did not compile: ${log}`);
  }
  return shader;
}

export class Program {
  private readonly gl: WebGL2RenderingContext;
  private readonly program: WebGLProgram;
  private readonly places = new Map<string, WebGLUniformLocation | null>();

  constructor(gl: WebGL2RenderingContext, source: { vertex: string; fragment: string }) {
    this.gl = gl;
    this.program = gl.createProgram()!;
    const vertex = compile(gl, gl.VERTEX_SHADER, source.vertex);
    const fragment = compile(gl, gl.FRAGMENT_SHADER, source.fragment);
    gl.attachShader(this.program, vertex);
    gl.attachShader(this.program, fragment);
    gl.linkProgram(this.program);
    gl.deleteShader(vertex);
    gl.deleteShader(fragment);
    if (!gl.getProgramParameter(this.program, gl.LINK_STATUS) && !gl.isContextLost()) {
      throw new Error(`program did not link: ${gl.getProgramInfoLog(this.program)}`);
    }
  }

  use(): this {
    // biome-ignore lint/correctness/useHookAtTopLevel: WebGL's useProgram, not a React hook.
    this.gl.useProgram(this.program);
    return this;
  }

  /** Sets a uniform by the number of values given. Names the program does not use are ignored. */
  set(name: string, ...v: number[]): this {
    const { gl } = this;
    const at = this.place(name);
    if (at === null) return this;
    if (v.length === 1) gl.uniform1f(at, v[0]!);
    else if (v.length === 2) gl.uniform2f(at, v[0]!, v[1]!);
    else if (v.length === 3) gl.uniform3f(at, v[0]!, v[1]!, v[2]!);
    else gl.uniform4f(at, v[0]!, v[1]!, v[2]!, v[3]!);
    return this;
  }

  setArray(name: string, values: Float32Array): this {
    const at = this.place(name);
    if (at !== null) this.gl.uniform4fv(at, values);
    return this;
  }

  texture(name: string, unit: number): this {
    const at = this.place(name);
    if (at !== null) this.gl.uniform1i(at, unit);
    return this;
  }

  private place(name: string): WebGLUniformLocation | null {
    let at = this.places.get(name);
    if (at === undefined) {
      at = this.gl.getUniformLocation(this.program, name);
      this.places.set(name, at);
    }
    return at;
  }
}

/** Per-instance attributes in one interleaved buffer. */
export class Instances {
  count = 0;
  private readonly gl: WebGL2RenderingContext;
  private readonly vao: WebGLVertexArrayObject;
  private readonly buffer: WebGLBuffer;
  private capacity = 0;

  constructor(gl: WebGL2RenderingContext, sizes: readonly number[], perVertex = false) {
    this.gl = gl;
    this.vao = gl.createVertexArray()!;
    this.buffer = gl.createBuffer()!;
    gl.bindVertexArray(this.vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.buffer);
    const stride = sizes.reduce((a, b) => a + b, 0) * 4;
    let offset = 0;
    sizes.forEach((size, i) => {
      gl.enableVertexAttribArray(i);
      gl.vertexAttribPointer(i, size, gl.FLOAT, false, stride, offset);
      if (!perVertex) gl.vertexAttribDivisor(i, 1);
      offset += size * 4;
    });
    gl.bindVertexArray(null);
  }

  fill(data: Float32Array, count: number): void {
    const { gl } = this;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.buffer);
    if (data.byteLength > this.capacity) {
      this.capacity = data.byteLength;
      gl.bufferData(gl.ARRAY_BUFFER, data, gl.DYNAMIC_DRAW);
    } else if (data.byteLength > 0) gl.bufferSubData(gl.ARRAY_BUFFER, 0, data);
    this.count = count;
  }

  bind(): void {
    this.gl.bindVertexArray(this.vao);
  }
}

/** A float texture read texel by texel: `width` texels of four floats per row, one row per item. */
export class Table {
  private readonly gl: WebGL2RenderingContext;
  private readonly texture: WebGLTexture;
  private readonly width: number;
  private rows = 0;

  constructor(gl: WebGL2RenderingContext, width: number) {
    this.gl = gl;
    this.width = width;
    this.texture = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, this.texture);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  }

  /** `data` holds at least `rows` rows and may be longer. */
  fill(unit: number, data: Float32Array, rows: number): void {
    const { gl, width } = this;
    gl.activeTexture(gl.TEXTURE0 + unit);
    gl.bindTexture(gl.TEXTURE_2D, this.texture);
    if (rows === 0) return;
    const room = Math.floor(data.length / (width * 4));
    if (room !== this.rows) {
      this.rows = room;
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, width, room, 0, gl.RGBA, gl.FLOAT, data);
    } else gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, width, rows, gl.RGBA, gl.FLOAT, data);
  }
}
