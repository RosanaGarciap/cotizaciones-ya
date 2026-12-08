// Seeds initial test data with real bcrypt password hashes and item_company -> producto/servicio hierarchy.
import bcrypt from 'bcrypt';
import { pool } from './pool.js';

const SALT_ROUNDS = 10;
const DEFAULT_TEST_PASSWORD = process.env.SEED_PASSWORD || 'CotizacionesYa2026!';

async function seed() {
  const client = await pool.connect();

  try {
    await client.query('BEGIN');

    // 1. Ensure system "Fee Free" (0% IVA) category exists
    const feeFreeRes = await client.query(
      `SELECT id FROM categorias
       WHERE es_sistema = TRUE OR LOWER(TRIM(titulo)) = 'fee free'
       ORDER BY id ASC
       LIMIT 1`
    );

    let feeFreeId = feeFreeRes.rows[0]?.id;
    if (!feeFreeId) {
      const insertedFeeFree = await client.query(
        `INSERT INTO categorias (empresa_id, titulo, descripcion, iva_porcentaje, es_sistema)
         VALUES (NULL, 'Fee Free', 'Categoría base del sistema libre de impuesto (0% IVA)', 0.00, TRUE)
         RETURNING id`
      );
      feeFreeId = insertedFeeFree.rows[0].id;
    }

    // 2. Seed companies (idempotent on RIF)
    const companiesData = [
      { nombre: 'Logística y Alimentos Andina C.A.', rif: 'J-40123456-7' },
      { nombre: 'Soluciones Técnicas del Sur S.A.', rif: 'J-50987654-3' },
    ];

    const companyIds = {};
    for (const comp of companiesData) {
      const res = await client.query(
        `INSERT INTO empresas (nombre, rif, activa)
         VALUES ($1, $2, TRUE)
         ON CONFLICT (rif) DO UPDATE SET nombre = EXCLUDED.nombre, activa = TRUE
         RETURNING id, rif`,
        [comp.nombre, comp.rif]
      );
      companyIds[res.rows[0].rif] = res.rows[0].id;
    }

    const empAndinaId = companyIds['J-40123456-7'];
    const empSurId = companyIds['J-50987654-3'];

    // 3. Seed users with real bcrypt hashes (admin, regente, cotizador)
    const passwordHash = await bcrypt.hash(DEFAULT_TEST_PASSWORD, SALT_ROUNDS);

    const usersData = [
      {
        empresa_id: null,
        nombre: 'Admin Sistema',
        email: 'admin@cotizacionesya.local',
        rol: 'admin',
      },
      {
        empresa_id: empAndinaId,
        nombre: 'Carlos Regente',
        email: 'regente.andina@cotizacionesya.local',
        rol: 'regente',
      },
      {
        empresa_id: empAndinaId,
        nombre: 'Ana Cotizadora',
        email: 'cotizador.andina@cotizacionesya.local',
        rol: 'cotizador',
      },
      {
        empresa_id: empSurId,
        nombre: 'Sofía Regente',
        email: 'regente.sur@cotizacionesya.local',
        rol: 'regente',
      },
    ];

    const userIds = {};
    for (const u of usersData) {
      const normalizedEmail = u.email.toLowerCase();
      const res = await client.query(
        `INSERT INTO usuarios (empresa_id, nombre, email, password_hash, rol, activo)
         VALUES ($1, $2, $3, $4, $5, TRUE)
         ON CONFLICT (email) DO UPDATE
           SET empresa_id = EXCLUDED.empresa_id,
               nombre = EXCLUDED.nombre,
               password_hash = EXCLUDED.password_hash,
               rol = EXCLUDED.rol,
               activo = TRUE
         RETURNING id, email`,
        [u.empresa_id, u.nombre, normalizedEmail, passwordHash, u.rol]
      );
      userIds[res.rows[0].email] = res.rows[0].id;
    }

    const regenteAndinaId = userIds['regente.andina@cotizacionesya.local'];
    const cotizadorAndinaId = userIds['cotizador.andina@cotizacionesya.local'];
    const regenteSurId = userIds['regente.sur@cotizacionesya.local'];

    // 4. Seed company categories with differentiated IVA rates
    async function upsertCategory(empresaId, titulo, descripcion, ivaPorcentaje) {
      const existing = await client.query(
        `SELECT id FROM categorias
         WHERE empresa_id = $1 AND LOWER(TRIM(titulo)) = LOWER(TRIM($2))
         LIMIT 1`,
        [empresaId, titulo]
      );
      if (existing.rows[0]) {
        return existing.rows[0].id;
      }
      const inserted = await client.query(
        `INSERT INTO categorias (empresa_id, titulo, descripcion, iva_porcentaje, es_sistema)
         VALUES ($1, $2, $3, $4, FALSE)
         RETURNING id`,
        [empresaId, titulo, descripcion, ivaPorcentaje]
      );
      return inserted.rows[0].id;
    }

    const catTransporteAndinaId = await upsertCategory(
      empAndinaId,
      'Transporte Terrestre Nacional',
      'Fletes y traslados dentro del país sin IVA',
      0.0
    );
    const catAlimentos8Id = await upsertCategory(
      empAndinaId,
      'Alimentos Gravados (8%)',
      'Productos alimenticios con alícuota reducida del 8%',
      8.0
    );
    const catInsumos16Id = await upsertCategory(
      empAndinaId,
      'Insumos Generales (16%)',
      'Materiales y empaques con IVA general del 16%',
      16.0
    );
    const catSoporteSur16Id = await upsertCategory(
      empSurId,
      'Soporte Técnico',
      'Servicios de mantenimiento y configuración',
      16.0
    );

    // 5. Helper to insert item_company first and then producto or servicio with returned item_id
    async function insertCatalogItem({
      empresaId,
      tipoItem,
      categoriaId,
      creadoPor,
      revisadoPor = null,
      nombre,
      marca = '',
      fabricante = '',
      descripcion = '',
      precioUnitario,
      estadoAprobacion = 'aprobado',
    }) {
      const parentRes = await client.query(
        `INSERT INTO item_company (empresa_id, tipo_item)
         VALUES ($1, $2)
         RETURNING item_id`,
        [empresaId, tipoItem]
      );
      const itemId = parentRes.rows[0].item_id;

      if (tipoItem === 'producto') {
        await client.query(
          `INSERT INTO producto (
             item_id, categoria_id, creado_por, revisado_por,
             nombre, marca, fabricante, descripcion, precio_unitario,
             estado_aprobacion, activo
           )
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, TRUE)`,
          [
            itemId,
            categoriaId,
            creadoPor,
            revisadoPor,
            nombre,
            marca,
            fabricante,
            descripcion,
            precioUnitario,
            estadoAprobacion,
          ]
        );
      } else {
        await client.query(
          `INSERT INTO servicio (
             item_id, categoria_id, creado_por, revisado_por,
             nombre, descripcion, precio_unitario,
             estado_aprobacion, activo
           )
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, TRUE)`,
          [
            itemId,
            categoriaId,
            creadoPor,
            revisadoPor,
            nombre,
            descripcion,
            precioUnitario,
            estadoAprobacion,
          ]
        );
      }

      return itemId;
    }

    const servicioFleteId = await insertCatalogItem({
      empresaId: empAndinaId,
      tipoItem: 'servicio',
      categoriaId: catTransporteAndinaId,
      creadoPor: regenteAndinaId,
      revisadoPor: regenteAndinaId,
      nombre: 'Flete Camión 350 Nacional',
      descripcion: 'Traslado de carga seca entre ciudades principales',
      precioUnitario: 250.0,
      estadoAprobacion: 'aprobado',
    });

    const productoCorteId = await insertCatalogItem({
      empresaId: empAndinaId,
      tipoItem: 'producto',
      categoriaId: catAlimentos8Id,
      creadoPor: cotizadorAndinaId,
      revisadoPor: regenteAndinaId,
      nombre: 'Corte de Res Premium (kg)',
      marca: 'Andina Prime',
      fabricante: 'Frigorífico Los Andes',
      descripcion: 'Carne de res refrigerada por kilogramo',
      precioUnitario: 10.0,
      estadoAprobacion: 'aprobado',
    });

    await insertCatalogItem({
      empresaId: empAndinaId,
      tipoItem: 'producto',
      categoriaId: catInsumos16Id,
      creadoPor: cotizadorAndinaId,
      revisadoPor: regenteAndinaId,
      nombre: 'Caja de Empaque Reforzada',
      marca: 'PackPro',
      fabricante: 'Empaques Industriales C.A.',
      descripcion: 'Empaque industrial para despacho',
      precioUnitario: 20.0,
      estadoAprobacion: 'aprobado',
    });

    await insertCatalogItem({
      empresaId: empAndinaId,
      tipoItem: 'servicio',
      categoriaId: feeFreeId,
      creadoPor: cotizadorAndinaId,
      revisadoPor: null,
      nombre: 'Guía de Despacho Exenta',
      descripcion: 'Trámite documental libre de impuesto (0% IVA)',
      precioUnitario: 15.0,
      estadoAprobacion: 'pendiente_creacion',
    });

    await insertCatalogItem({
      empresaId: empSurId,
      tipoItem: 'servicio',
      categoriaId: catSoporteSur16Id,
      creadoPor: regenteSurId,
      revisadoPor: regenteSurId,
      nombre: 'Revisión Preventiva de Equipos',
      descripcion: 'Diagnóstico y limpieza de estaciones de trabajo',
      precioUnitario: 80.0,
      estadoAprobacion: 'aprobado',
    });

    // 6. Seed sample quotation referencing item_id from item_company
    const existingCot = await client.query(
      `SELECT id FROM cotizaciones WHERE empresa_id = $1 AND codigo = $2 LIMIT 1`,
      [empAndinaId, 'COT-000001']
    );

    if (!existingCot.rows[0]) {
      const cotRes = await client.query(
        `INSERT INTO cotizaciones (
           empresa_id, creado_por, codigo, cliente_nombre,
           subtotal_sin_iva, total_iva, total_con_iva
         )
         VALUES ($1, $2, 'COT-000001', 'Distribuidora Central C.A.', 350.00, 8.00, 358.00)
         RETURNING id`,
        [empAndinaId, cotizadorAndinaId]
      );
      const cotizacionId = cotRes.rows[0].id;

      await client.query(
        `INSERT INTO detalle_cotizacion (
           cotizacion_id, empresa_id, item_id,
           nombre_snapshot, categoria_snapshot, iva_porcentaje_snapshot,
           cantidad, precio_unitario_snapshot,
           subtotal_linea, iva_linea, total_linea
         )
         VALUES
           ($1, $2, $3, 'Flete Camión 350 Nacional', 'Transporte Terrestre Nacional', 0.00, 1.00, 250.00, 250.00, 0.00, 250.00),
           ($1, $2, $4, 'Corte de Res Premium (kg)', 'Alimentos Gravados (8%)', 8.00, 10.00, 10.00, 100.00, 8.00, 108.00)`,
        [cotizacionId, empAndinaId, servicioFleteId, productoCorteId]
      );
    }

    await client.query('COMMIT');

    console.log('Seed completado con éxito.');
    console.log('Usuarios de prueba (contraseña por defecto:', DEFAULT_TEST_PASSWORD + '):');
    console.log(' - admin@cotizacionesya.local (rol: admin)');
    console.log(' - regente.andina@cotizacionesya.local (rol: regente)');
    console.log(' - cotizador.andina@cotizacionesya.local (rol: cotizador)');
    console.log(' - regente.sur@cotizacionesya.local (rol: regente)');
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('Error ejecutando seed:', err);
    process.exitCode = 1;
  } finally {
    client.release();
    await pool.end();
  }
}

seed();