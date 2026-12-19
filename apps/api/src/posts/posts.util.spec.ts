import { collectMentions, MAX_HASHTAGS, collectHashtags, normalizeTag } from './posts.util';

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

describe('collectMentions', () => {
  it('toma @usuarios válidos, en minúsculas, únicos y con tope', () => {
    expect(collectMentions('hola @Ana y @ana, (@luis_2) @bo')).toEqual(['ana', 'luis_2']); // @bo: muy corto
  });
  it('no confunde correos ni arrobas pegadas a palabras', () => {
    expect(collectMentions('escríbeme a yo@correo.com o x@@ana @ana@')).toEqual([]);
  });
  it('máximo 5', () => {
    expect(collectMentions('@aaa @bbb @ccc @ddd @eee @fff @ggg')).toHaveLength(5);
  });
  it('sin texto, nada', () => {
    expect(collectMentions(undefined)).toEqual([]);
    expect(collectMentions(null)).toEqual([]);
  });
});
