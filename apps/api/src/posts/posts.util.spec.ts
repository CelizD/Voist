import { MAX_HASHTAGS, collectHashtags, normalizeTag } from './posts.util';

describe('hashtags', () => {
  it('normaliza: minúsculas, sin #, y rechaza inválidos', () => {
    expect(normalizeTag('#Voist')).toBe('voist');
    expect(normalizeTag('  Música ')).toBe('música');
    expect(normalizeTag('con espacio')).toBeNull();
    expect(normalizeTag('')).toBeNull();
    expect(normalizeTag('x'.repeat(31))).toBeNull();
  });
  it('une explícitos y de la descripción, sin duplicados', () => {
    expect(collectHashtags(['Voist', '#voist'], 'hola #Mundo y #voist')).toEqual(['voist', 'mundo']);
  });
  it('no toma # a mitad de palabra y respeta el tope', () => {
    expect(collectHashtags([], 'a#b #ok')).toEqual(['ok']);
    const many = Array.from({ length: 30 }, (_, i) => `t${i}`);
    expect(collectHashtags(many)).toHaveLength(MAX_HASHTAGS);
  });
});
