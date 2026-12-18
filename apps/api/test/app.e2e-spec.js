"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const common_1 = require("@nestjs/common");
const testing_1 = require("@nestjs/testing");
const client_1 = require("@prisma/client");
const supertest_1 = __importDefault(require("supertest"));
process.env.JWT_SECRET = 'e2e-secret';
process.env.DISABLE_AUDIO_QUEUE = '1';
process.env.DATABASE_URL ??= 'postgresql://voist:voist@localhost:5432/voist';
// Importar después de fijar el entorno.
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { AppModule } = require('../src/app.module');
describe('Voist API (e2e, PostgreSQL real)', () => {
    let app;
    const db = new client_1.PrismaClient();
    const api = () => (0, supertest_1.default)(app.getHttpServer());
    const tokens = {};
    const ids = {};
    const register = async (name) => {
        const res = await api().post('/v1/auth/register')
            .send({ email: `${name}@test.com`, username: name, password: 'secreto123', acceptTerms: true }).expect(201);
        tokens[name] = res.body.accessToken;
        ids[name] = res.body.user.id;
        return res.body;
    };
    const auth = (name) => ({ Authorization: `Bearer ${tokens[name]}` });
    const asset = (ownerId, over = {}) => db.audioAsset.create({
        data: {
            ownerId, purpose: 'POST', status: 'READY', rawKey: 'raw/x', key: `audio/${ownerId}/${Math.random()}.m4a`,
            durationMs: 5000, waveform: [10, 50, 100], ...over,
        },
    });
    const publish = async (as, body) => {
        const a = await asset(ids[as]);
        return api().post('/v1/posts').set(auth(as)).send({ assetId: a.id, ...body });
    };
    beforeAll(async () => {
        await db.$executeRawUnsafe('TRUNCATE "User" CASCADE');
        const mod = await testing_1.Test.createTestingModule({ imports: [AppModule] }).compile();
        app = mod.createNestApplication();
        app.useGlobalPipes(new common_1.ValidationPipe({ transform: true, whitelist: true, forbidNonWhitelisted: true }));
        app.enableVersioning({ type: common_1.VersioningType.URI, defaultVersion: '1' });
        await app.init();
        for (const n of ['ana', 'bob', 'cami'])
            await register(n);
    });
    afterAll(async () => {
        await app.close();
        await db.$disconnect();
    });
    describe('auth', () => {
        it('rotación de refresh y detección de reutilización', async () => {
            const login = await api().post('/v1/auth/login').send({ identifier: 'ana', password: 'secreto123' }).expect(200);
            const r1 = login.body.refreshToken;
            const rotated = await api().post('/v1/auth/refresh').send({ refreshToken: r1 }).expect(200);
            expect(rotated.body.refreshToken).not.toBe(r1);
            await api().post('/v1/auth/refresh').send({ refreshToken: r1 }).expect(401); // reutilizado
            await api().post('/v1/auth/refresh').send({ refreshToken: rotated.body.refreshToken }).expect(401); // sesiones cerradas
        });
        it('rechaza credenciales inválidas y rutas sin token', async () => {
            await api().post('/v1/auth/login').send({ identifier: 'ana', password: 'mala' }).expect(401);
            await api().get('/v1/auth/me').expect(401);
            await api().get('/v1/auth/me').set(auth('ana')).expect(200);
        });
    });
    describe('publicaciones (F05)', () => {
        let postId;
        it('crea una publicación sin exponer claves de almacenamiento y extrae hashtags', async () => {
            const res = await publish('ana', {
                title: 'Hola', description: 'mi primera voz #Mundo', hashtags: ['#Voist'], audience: 'FOLLOWERS', category: 'historias',
            }).then((r) => { expect(r.status).toBe(201); return r; });
            postId = res.body.id;
            expect(res.body.hashtags.sort()).toEqual(['mundo', 'voist']);
            expect(res.body.durationMs).toBe(5000);
            expect(JSON.stringify(res.body)).not.toMatch(/audio\/|audioKey|assetId/);
        });
        it('valida el audio: ajeno, no listo, de otro propósito y ya usado', async () => {
            const foreign = await asset(ids.bob);
            await api().post('/v1/posts').set(auth('ana')).send({ assetId: foreign.id }).expect(400);
            const processing = await asset(ids.ana, { status: 'PROCESSING', key: null });
            await api().post('/v1/posts').set(auth('ana')).send({ assetId: processing.id }).expect(400);
            const bio = await asset(ids.ana, { purpose: 'VOICE_BIO' });
            await api().post('/v1/posts').set(auth('ana')).send({ assetId: bio.id }).expect(400);
            const used = await db.post.findUniqueOrThrow({ where: { id: postId } });
            await api().post('/v1/posts').set(auth('ana')).send({ assetId: used.assetId }).expect(409);
            await api().post('/v1/posts').set(auth('ana')).send({ assetId: 'no-uuid' }).expect(400);
            await api().post('/v1/posts').send({ assetId: foreign.id }).expect(401);
        });
        it('audiencia FOLLOWERS: solo seguidores aceptados', async () => {
            await api().get(`/v1/posts/${postId}`).expect(404);
            await api().get(`/v1/posts/${postId}`).set(auth('bob')).expect(404);
            await api().get(`/v1/posts/${postId}`).set(auth('ana')).expect(200);
            await api().post('/v1/users/ana/follow').set(auth('bob')).expect(200);
            await api().get(`/v1/posts/${postId}`).set(auth('bob')).expect(200);
            await api().get(`/v1/posts/${postId}`).set(auth('cami')).expect(404);
        });
        it('audiencia CLOSE_CIRCLE: solo el círculo cercano', async () => {
            await api().patch(`/v1/posts/${postId}`).set(auth('ana')).send({ audience: 'CLOSE_CIRCLE' }).expect(200);
            await api().get(`/v1/posts/${postId}`).set(auth('bob')).expect(404); // sigue a ana, pero no es del círculo
            await api().post('/v1/users/me/close-circle/bob').set(auth('ana')).expect(204);
            await api().get(`/v1/posts/${postId}`).set(auth('bob')).expect(200);
            await api().get(`/v1/posts/${postId}`).set(auth('cami')).expect(404);
            const list = await api().get('/v1/users/me/close-circle').set(auth('ana')).expect(200);
            expect(list.body.map((u) => u.username)).toEqual(['bob']);
            await api().post('/v1/users/me/close-circle/ana').set(auth('ana')).expect(400);
        });
        it('PRIVATE: solo el autor; PUBLIC: cualquiera, incluso anónimo', async () => {
            await api().patch(`/v1/posts/${postId}`).set(auth('ana')).send({ audience: 'PRIVATE' }).expect(200);
            await api().get(`/v1/posts/${postId}`).set(auth('bob')).expect(404);
            await api().get(`/v1/posts/${postId}`).set(auth('ana')).expect(200);
            await api().patch(`/v1/posts/${postId}`).set(auth('ana')).send({ audience: 'PUBLIC' }).expect(200);
            await api().get(`/v1/posts/${postId}`).expect(200);
        });
        it('solo el autor edita, borra y fija; el modo de escucha no se puede cambiar', async () => {
            await api().patch(`/v1/posts/${postId}`).set(auth('bob')).send({ title: 'x' }).expect(404);
            await api().delete(`/v1/posts/${postId}`).set(auth('bob')).expect(404);
            await api().post(`/v1/posts/${postId}/pin`).set(auth('bob')).expect(404);
            await api().patch(`/v1/posts/${postId}`).set(auth('ana')).send({ listenMode: 'ONE_LISTEN' }).expect(400);
        });
        it('hashtags: listado público y paginación por cursor', async () => {
            for (let i = 0; i < 2; i++)
                await publish('ana', { hashtags: ['musica'] }).then((r) => expect(r.status).toBe(201));
            await publish('ana', { hashtags: ['musica'], audience: 'PRIVATE' });
            const page1 = await api().get('/v1/posts/hashtag/musica?limit=1').expect(200);
            expect(page1.body.items).toHaveLength(1);
            expect(page1.body.nextCursor).toBeTruthy();
            const page2 = await api().get(`/v1/posts/hashtag/musica?limit=5&cursor=${page1.body.nextCursor}`).expect(200);
            expect(page2.body.items).toHaveLength(1); // la PRIVATE no aparece
            expect(page2.body.nextCursor).toBeNull();
            await api().get('/v1/posts/hashtag/%20').expect(400);
        });
        it('fijar: una sola fijada por perfil y primera en el listado', async () => {
            const all = await api().get('/v1/users/ana/posts?limit=50').set(auth('ana')).expect(200);
            const [a, b] = [all.body.items[2].id, all.body.items[1].id];
            await api().post(`/v1/posts/${a}/pin`).set(auth('ana')).expect(204);
            await api().post(`/v1/posts/${b}/pin`).set(auth('ana')).expect(204);
            const after = await api().get('/v1/users/ana/posts?limit=50').set(auth('ana')).expect(200);
            expect(after.body.items[0].id).toBe(b);
            expect(after.body.items.filter((p) => p.pinned)).toHaveLength(1);
            await api().delete(`/v1/posts/${b}/pin`).set(auth('ana')).expect(204);
        });
        it('cuenta privada: las publicaciones públicas solo las ven seguidores aceptados', async () => {
            await api().patch('/v1/users/me').set(auth('ana')).send({ isPrivate: true }).expect(200);
            const anon = await api().get('/v1/users/ana/posts').expect(200);
            expect(anon.body.items).toHaveLength(0);
            const cami = await api().get('/v1/users/ana/posts').set(auth('cami')).expect(200);
            expect(cami.body.items).toHaveLength(0);
            const bob = await api().get('/v1/users/ana/posts').set(auth('bob')).expect(200);
            expect(bob.body.items.length).toBeGreaterThan(0);
            await api().patch('/v1/users/me').set(auth('ana')).send({ isPrivate: false }).expect(200);
        });
        it('bloqueo: el bloqueado deja de ver perfil y publicaciones', async () => {
            await api().get(`/v1/posts/${postId}`).set(auth('cami')).expect(200);
            await api().post('/v1/users/ana/block').set(auth('cami')).expect(204);
            await api().get(`/v1/posts/${postId}`).set(auth('cami')).expect(404);
            await api().get('/v1/users/ana').set(auth('cami')).expect(404);
            await api().get(`/v1/posts/${postId}`).set(auth('ana')).expect(200);
            await api().delete('/v1/users/ana/block').set(auth('cami')).expect(204);
        });
        it('borrar es lógico: desaparece de todas partes', async () => {
            await api().delete(`/v1/posts/${postId}`).set(auth('ana')).expect(204);
            await api().get(`/v1/posts/${postId}`).set(auth('ana')).expect(404);
            const list = await api().get('/v1/users/ana/posts?limit=50').set(auth('ana')).expect(200);
            expect(list.body.items.find((p) => p.id === postId)).toBeUndefined();
        });
        it('límite de 20 publicaciones por día', async () => {
            const a = await asset(ids.cami);
            await db.post.createMany({
                data: Array.from({ length: 20 }, () => ({ authorId: ids.cami, status: 'READY' })),
            });
            await api().post('/v1/posts').set(auth('cami')).send({ assetId: a.id }).expect(429);
        });
        it('categorías disponibles y validación de categoría', async () => {
            const cats = await api().get('/v1/posts/categories').expect(200);
            expect(cats.body).toContain('humor');
            const a = await asset(ids.bob);
            await api().post('/v1/posts').set(auth('bob')).send({ assetId: a.id, category: 'inventada' }).expect(400);
        });
    });
    describe('bio de voz (F03.05)', () => {
        it('solo acepta un audio propio, listo y de propósito VOICE_BIO; no expone claves', async () => {
            const mine = await asset(ids.bob, { purpose: 'VOICE_BIO' });
            const foreign = await asset(ids.ana, { purpose: 'VOICE_BIO' });
            await api().patch('/v1/users/me').set(auth('bob')).send({ voiceBioAssetId: foreign.id }).expect(400);
            await api().patch('/v1/users/me').set(auth('bob')).send({ voiceBioAssetId: mine.id }).expect(200);
            const profile = await api().get('/v1/users/bob').expect(200);
            expect(profile.body.hasVoiceBio).toBe(true);
            expect(JSON.stringify(profile.body)).not.toMatch(/voiceBioKey|avatarKey|audio\//);
            await api().patch('/v1/users/me').set(auth('bob')).send({ voiceBioAssetId: null }).expect(200);
            expect((await api().get('/v1/users/bob')).body.hasVoiceBio).toBe(false);
        });
    });
});
