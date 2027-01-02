// Logical allocations requested from WebGL. Driver padding, renderbuffers,
// default framebuffer, deferred reclamation and browser memory are unknown.
export function meter(gl) {
  const buffers = new WeakMap(),
    textures = new WeakMap(),
    bound = new Map();
  const live = {
    buffers: 0,
    textures: 0,
    peak: 0,
    peakTransfer: 0,
    uploads: 0,
    deletes: 0,
    unknownFormats: 0,
  };
  const sizes = new Map([
    [gl.R8, 1],
    [gl.RG8, 2],
    [gl.RGB8, 3],
    [gl.RGBA8, 4],
    [gl.SRGB8_ALPHA8, 4],
  ]);
  function wrap(name, after) {
    const native = gl[name].bind(gl);
    gl[name] = function (...args) {
      const result = native(...args);
      after(...args);
      return result;
    };
  }
  function change(type, map, obj, n) {
    if (!obj || !Number.isFinite(n)) return;
    live[type] += n - (map.get(obj) || 0);
    map.set(obj, n);
    live.peak = Math.max(live.peak, live.textures + live.buffers);
  }
  const elements = new Map();
  let vao = null,
    unit = gl.TEXTURE0;
  const boundTextures = new Map();
  wrap("bindVertexArray", (obj) => (vao = obj));
  wrap("deleteVertexArray", (obj) => elements.delete(obj));
  wrap("bindBuffer", (target, b) =>
    target === gl.ELEMENT_ARRAY_BUFFER ? elements.set(vao, b) : bound.set(target, b),
  );
  wrap("activeTexture", (v) => (unit = v));
  wrap("bindTexture", (t, tex) => boundTextures.set(unit * 65536 + t, tex));
  wrap("bufferData", (target, data, usage, offset = 0, length) => {
    // Element buffers belong to the active VAO. Bindings tracked from a
    // different VAO are not reliable, so sample only when allocating.
    const b = target === gl.ELEMENT_ARRAY_BUFFER ? elements.get(vao) : bound.get(target);
    change(
      "buffers",
      buffers,
      b,
      typeof data === "number"
        ? data
        : length
          ? length * data.BYTES_PER_ELEMENT
          : data.byteLength - offset * data.BYTES_PER_ELEMENT,
    );
  });
  wrap("deleteBuffer", (b) => change("buffers", buffers, b, 0));
  function allocate(binding, levels, format, w, h, d = 1) {
    const tex = boundTextures.get(unit * 65536 + binding);
    if (!sizes.has(format)) {
      live.unknownFormats++;
      return;
    }
    let n = 0;
    for (let i = 0; i < levels; i++) {
      n += w * h * d * sizes.get(format);
      w = Math.max(1, w >> 1);
      h = Math.max(1, h >> 1);
    }
    change("textures", textures, tex, n);
  }
  wrap("texStorage2D", (t, ...a) => {
    if (t === gl.TEXTURE_2D) allocate(gl.TEXTURE_2D, ...a);
  });
  wrap("texStorage3D", (t, ...a) => {
    if (t === gl.TEXTURE_2D_ARRAY) allocate(gl.TEXTURE_2D_ARRAY, ...a);
  });
  wrap("deleteTexture", (t) => {
    if (textures.get(t)) live.deletes++;
    change("textures", textures, t, 0);
  });
  for (const name of ["texSubImage2D", "texSubImage3D"])
    wrap(name, (...args) => {
      const input = args.at(-1);
      const bytes = input?.byteLength ?? (input?.width || 0) * (input?.height || 0) * 4;
      live.peakTransfer = Math.max(bytes, live.peakTransfer);
      live.uploads++;
    });
  return live;
}
