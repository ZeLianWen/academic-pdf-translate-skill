/**
 * pdf.js 在 Node 环境导入时会检测 DOMMatrix/ImageData/Path2D。
 * 本技能只做文本层解析，不需要 canvas 渲染，因此提供最小兼容实现，
 * 避免在无 @napi-rs/canvas 的环境里抛出 ReferenceError。
 */

class SimpleDOMMatrix {
  constructor(init) {
    this.a = 1; this.b = 0; this.c = 0; this.d = 1; this.e = 0; this.f = 0;
    if (init instanceof SimpleDOMMatrix) {
      this.a = init.a; this.b = init.b; this.c = init.c;
      this.d = init.d; this.e = init.e; this.f = init.f;
    } else if (Array.isArray(init)) {
      if (init.length === 6) {
        [this.a, this.b, this.c, this.d, this.e, this.f] = init;
      } else if (init.length >= 16) {
        this.a = init[0]; this.b = init[1];
        this.c = init[4]; this.d = init[5];
        this.e = init[12]; this.f = init[13];
      }
    }
  }

  #assign(m) {
    this.a = m.a; this.b = m.b; this.c = m.c;
    this.d = m.d; this.e = m.e; this.f = m.f;
    return this;
  }

  multiply(other) {
    const o = other instanceof SimpleDOMMatrix ? other : new SimpleDOMMatrix(other);
    return new SimpleDOMMatrix([
      this.a * o.a + this.c * o.b,
      this.b * o.a + this.d * o.b,
      this.a * o.c + this.c * o.d,
      this.b * o.c + this.d * o.d,
      this.a * o.e + this.c * o.f + this.e,
      this.b * o.e + this.d * o.f + this.f
    ]);
  }

  multiplySelf(other) {
    return this.#assign(this.multiply(other));
  }

  preMultiplySelf(other) {
    const o = other instanceof SimpleDOMMatrix ? other : new SimpleDOMMatrix(other);
    return this.#assign(o.multiply(this));
  }

  translate(x = 0, y = 0) {
    this.e += this.a * x + this.c * y;
    this.f += this.b * x + this.d * y;
    return this;
  }

  scale(x = 1, y = x) {
    this.a *= x; this.b *= x; this.c *= y; this.d *= y;
    return this;
  }

  invertSelf() {
    const det = this.a * this.d - this.b * this.c;
    if (!det) throw new Error('Non-invertible matrix');
    const { a, b, c, d, e, f } = this;
    this.a = d / det;
    this.b = -b / det;
    this.c = -c / det;
    this.d = a / det;
    this.e = (c * f - d * e) / det;
    this.f = (b * e - a * f) / det;
    return this;
  }

  inverse() {
    return new SimpleDOMMatrix(this).invertSelf();
  }

  transformPoint(x, y) {
    return {
      x: this.a * x + this.c * y + this.e,
      y: this.b * x + this.d * y + this.f
    };
  }

  toString() {
    return `matrix(${this.a}, ${this.b}, ${this.c}, ${this.d}, ${this.e}, ${this.f})`;
  }
}

globalThis.DOMMatrix ||= SimpleDOMMatrix;
globalThis.ImageData ||= class SimpleImageData {
  constructor(data, width, height) {
    this.data = data;
    this.width = width;
    this.height = height;
  }
};
globalThis.Path2D ||= class SimplePath2D {
  addPath() {}
};

const pdfjs = await import('../node_modules/pdfjs-dist/legacy/build/pdf.mjs');

export const getDocument = pdfjs.getDocument;
export const OPS = pdfjs.OPS;
