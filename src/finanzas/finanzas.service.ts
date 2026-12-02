import { Injectable, BadRequestException, NotFoundException, OnModuleInit } from '@nestjs/common';
import { Repository } from 'typeorm/repository/Repository';
import { MovimientoFinanciero } from './movimientos_financieros.entity';
import { InjectRepository } from '@nestjs/typeorm';
import { CategoriaFinanciera } from './categorias_financieras.entity';
import { MetodoPago } from './metodos_pago.entity';
import { DondeAplica } from './donde-aplica.entity';
import { MovimientoCajaChica } from 'src/caja-chica/movimientos_caja_chica.entity';
import { MovimientoFinancieroPago } from './movimiento-financiero-pago.entity';
import { renameSync, unlinkSync, existsSync } from 'fs';
import { join, extname, basename } from 'path';
import { Express } from 'express';
import { MaquinariaService } from 'src/maquinaria/maquinaria.service';
import { BancosCajaChicaService } from 'src/bancos-caja-chica/bancos.caja-chica.service';

const LABELS_MAP: { [key: string]: string } = {
    archivo_prefactura: 'Prefactura',
    archivo_factura: 'Factura',
    archivo_nota_pago: 'Nota de Pago',
    archivo_pago: 'Pago',
    archivo_otra: 'Otra',
};

const CAMPOS_ARCHIVO_PERMITIDOS = ['archivo_factura', 'archivo_pago'];

@Injectable()
export class FinanzasService implements OnModuleInit {

    // Catálogo "Dónde se aplica": ids 1 y 2 fijos (Puerto Peñasco y Hermosillo,
    // por los datos ya guardados y el módulo obra-puerto-penasco que los interpreta);
    // los demás en orden alfabético. Se siembra solo si la tabla está vacía.
    private static readonly DONDE_APLICA_SEMILLA = [
        'PUERTO PEÑASCO',
        'HERMOSILLO',
        'EZCÁRCEGA, CAMPECHE',
        'IMPERIAL DEL GOLFO',
        'ZARAGOZA, S.L.P.',
    ];

    constructor(
        @InjectRepository(MovimientoFinanciero)
        private movimientoFinancieroRepo: Repository<MovimientoFinanciero>,
        @InjectRepository(CategoriaFinanciera)
        private categoriasFinancierasRepo: Repository<CategoriaFinanciera>,
        @InjectRepository(MetodoPago)
        private metodosPagoRepository: Repository<MetodoPago>,
        @InjectRepository(MovimientoCajaChica)
        private readonly movimientoCajaChicaRepo: Repository<MovimientoCajaChica>,
        @InjectRepository(MovimientoFinancieroPago)
        private pagosRepo: Repository<MovimientoFinancieroPago>,
        @InjectRepository(DondeAplica)
        private dondeAplicaRepo: Repository<DondeAplica>,
        private maquinariaService: MaquinariaService,
        private bancosCajaChicaService: BancosCajaChicaService,
    ) { }

    // La factura mueve dinero del banco: transferencia (2), tarjeta de
    // débito (3), cheque (4) o débito Banorte (6). Son los mismos métodos
    // que el módulo de Bancos/Caja Chica lee de la base.
    private esMovimientoBanco(mov: any): boolean {
        return [2, 3, 4, 6].includes(Number(mov?.metodo_pago_id));
    }

    private async refrescarSaldosSiAplica(mov: any) {
        if (this.esMovimientoBanco(mov)) {
            await this.bancosCajaChicaService.refrescarDrive();
        }
    }

    // El activo al que va ligada una factura de egreso de Maquinaria
    // (categoría 19). Solo entonces el archivo de Leasing se refresca.
    private activoDeMovimiento(mov: any): number | null {
        if (!mov) return null;
        const aplica = Number(mov.tipo_movimiento_id) === 2 && Number(mov.categoria_id) === 19;
        const id = Number(mov.activo_maquinaria_id);
        return aplica && id > 0 ? id : null;
    }

    private async refrescarLeasingSiAplica(mov: any) {
        if (this.activoDeMovimiento(mov) !== null) {
            await this.maquinariaService.refrescarDriveArchivo('leasing');
        }
    }

    // El Reporte lleva los datos del activo, así que una factura ligada a
    // un activo también lo refresca (mismo criterio que el Leasing).
    private async refrescarReporteSiAplica(mov: any) {
        if (this.activoDeMovimiento(mov) !== null) {
            await this.maquinariaService.refrescarDriveArchivo('reporte');
        }
    }

    async onModuleInit() {
        const conteo = await this.dondeAplicaRepo.count();
        if (conteo === 0) {
            await this.dondeAplicaRepo.save(
                FinanzasService.DONDE_APLICA_SEMILLA.map((nombre) => ({ nombre })),
            );
        }
    }

    getDondeAplica(): Promise<DondeAplica[]> {
        // Solo los activos (activo = 1). Los que quedaron sin valor (NULL)
        // también salen; solo se oculta el que tenga 0.
        return this.dondeAplicaRepo
            .createQueryBuilder('d')
            .where('d.activo = 1 OR d.activo IS NULL')
            .orderBy('d.nombre', 'ASC')
            .getMany();
    }


    // Parsea y valida las partes de pago. Devuelve [] si no es pago dividido.
    private parsearPagos(payload: any): { metodo_pago_id: number; importe: number }[] {
        const dividido = Number(payload.pago_dividido) === 1 || payload.pago_dividido === 'true';
        if (!dividido) return [];

        let pagos: any[] = [];
        try {
            pagos = typeof payload.pagos === 'string' ? JSON.parse(payload.pagos) : (payload.pagos || []);
        } catch {
            throw new BadRequestException('Formato de pagos inválido');
        }

        if (!Array.isArray(pagos) || pagos.length < 2) {
            throw new BadRequestException('El pago dividido requiere al menos 2 partes');
        }

        const limpios = pagos.map(p => ({
            metodo_pago_id: Number(p.metodo_pago_id),
            importe: Math.round(Number(p.importe) * 100) / 100,
        }));

        if (limpios.some(p => !p.metodo_pago_id || !(p.importe > 0))) {
            throw new BadRequestException('Cada parte necesita método de pago e importe mayor a 0');
        }

        const suma = limpios.reduce((s, p) => s + p.importe, 0);
        payload.importe_sin_iva = Math.round(suma * 100) / 100;

        const total = Number(payload.importe_sin_iva) || 0;
        if (Math.abs(suma - total) > 0.01) {
            throw new BadRequestException(
                `La suma de los pagos (${suma.toFixed(2)}) no coincide con el importe total (${total.toFixed(2)})`,
            );
        }
        return limpios;
    }

    private async guardarPagos(movimientoId: number, pagos: { metodo_pago_id: number; importe: number }[]) {
        await this.pagosRepo.delete({ movimiento_id: movimientoId });
        if (!pagos.length) return;
        await this.pagosRepo.save(
            pagos.map(p => this.pagosRepo.create({ movimiento_id: movimientoId, ...p })),
        );
    }

    async getPagosMovimiento(id: number) {
        return this.pagosRepo.find({ where: { movimiento_id: id }, order: { id: 'ASC' } });
    }
    async findMovimientos(anio?: string, mes?: string) {
        let where = '';
        if (anio && mes) {
            const fechaEfectiva = `
            CASE 
                WHEN m.fecha_factura IN ('1899-11-30', '0000-00-00') THEN m.fecha_pago 
                ELSE m.fecha_factura 
            END
        `;

            if (mes == '0')
                where = `WHERE YEAR(${fechaEfectiva}) = ${anio}`;
            else
                where = `WHERE YEAR(${fechaEfectiva}) = ${anio} AND MONTH(${fechaEfectiva}) = ${mes}`;
        }

        const sql = `
       SELECT m.*, mp.nombre AS metodo_pago,
  (SELECT GROUP_CONCAT(CONCAT(mp2.nombre, ': $', FORMAT(p.importe, 2)) SEPARATOR ' / ')
   FROM movimientos_financieros_pagos p
   JOIN metodos_pago mp2 ON mp2.id = p.metodo_pago_id
   WHERE p.movimiento_id = m.id) AS pagos_detalle
FROM movimientos_financieros m
        LEFT JOIN metodos_pago mp ON mp.id = m.metodo_pago_id
        ${where}
        ORDER BY m.orden, m.fecha_pago, m.fecha_pago ASC
    `;

        // console.log('SQL findMovimientos:', sql);

        const result = await this.movimientoFinancieroRepo.query(sql);
        return result;
    }

    async actualizarOrdenMasivo(items: { id: number; orden: number }[]) {
        return this.movimientoFinancieroRepo.manager.transaction(async (manager) => {
            for (const item of items) {
                await manager.query(
                    `UPDATE movimientos_financieros SET orden = ? WHERE id = ?`,
                    [item.orden, item.id]
                );
            }
            return { success: true, actualizados: items.length };
        });
    }

    getCategorias(id_categoria: number): Promise<CategoriaFinanciera[]> {
        return this.categoriasFinancierasRepo.find({
            where: { tipo_movimiento_id: id_categoria },
            order: { nombre: 'ASC' }
        });
    }


    async actualizarOrdenArchivos(id: number, campo: string, archivos: string[]) {
        // 1. Whitelist del campo (el nombre de columna no se puede parametrizar)
        if (!CAMPOS_ARCHIVO_PERMITIDOS.includes(campo)) {
            throw new BadRequestException('Campo inválido');
        }

        if (!Number.isInteger(id) || id <= 0) {
            throw new BadRequestException('Id inválido');
        }

        if (!Array.isArray(archivos) || !archivos.every(a => typeof a === 'string')) {
            throw new BadRequestException('Listado de archivos inválido');
        }

        // 2. Leer lo que hay actualmente en BD
        const rows = await this.movimientoFinancieroRepo.query(
            `SELECT ${campo} AS valor FROM movimientos_financieros WHERE id = ?`,
            [id],
        );
        if (!rows.length) {
            throw new NotFoundException('Movimiento no encontrado');
        }

        let actuales: string[] = [];
        try {
            const parsed = JSON.parse(rows[0].valor || '[]');
            actuales = Array.isArray(parsed) ? parsed : [];
        } catch {
            actuales = [];
        }

        // 3. Todos los archivos recibidos deben existir ya en BD (no se permite meter archivos nuevos)
        const setActuales = new Set(actuales);
        if (!archivos.every(a => setActuales.has(a))) {
            throw new BadRequestException('Hay archivos que no pertenecen a este movimiento');
        }

        // 4. Nuevo orden: primero lo que mandó el front, y al final lo que no mandó
        //    (por si el usuario quitó uno en el modal sin guardar todavía; así no se borra de BD)
        const ordenados = [...new Set(archivos)];
        for (const a of actuales) {
            if (!ordenados.includes(a)) ordenados.push(a);
        }

        // 5. Guardar
        await this.movimientoFinancieroRepo.query(
            `UPDATE movimientos_financieros SET ${campo} = ? WHERE id = ?`,
            [JSON.stringify(ordenados), id],
        );

        return { ok: true, campo, archivos: ordenados };
    }

    async buscarPorRazonSocial(texto: string): Promise<MovimientoFinanciero[]> {
        return this.movimientoFinancieroRepo
            .createQueryBuilder('mf')
            .select('mf.razon_social', 'razon_social')
            .addSelect('mf.rfc', 'rfc')
            .where('mf.razon_social LIKE :texto', { texto: `%${texto}%` })
            .groupBy('mf.rfc')
            .addGroupBy('mf.razon_social')
            .limit(10)
            .getRawMany();
    }

    getRazonSocial(rfc: any): Promise<any[]> {
        return this.movimientoFinancieroRepo
            .createQueryBuilder('m')
            .select('m.razon_social', 'razon_social')
            .where('m.rfc = :rfc', { rfc })
            .groupBy('m.razon_social')
            .getRawMany();
    }

    async buscarConceptosPorRfc(rfc: string, texto: string): Promise<any[]> {
        // Últimos movimientos del RFC, más recientes primero.
        // Fecha efectiva: fecha_factura, salvo centinela ('1899-11-30' / '0000-00-00'),
        // en cuyo caso se usa fecha_pago (igual que en findMovimientos).
        const query = this.movimientoFinancieroRepo
            .createQueryBuilder('mf')
            .select('mf.id', 'id')
            .addSelect('mf.concepto', 'concepto')
            .addSelect('mf.fecha_factura', 'fecha_factura')
            .addSelect('mf.fecha_pago', 'fecha_pago')
            .addSelect('mf.folio_fiscal', 'folio_fiscal')
            .addSelect('mf.importe_sin_iva', 'importe_sin_iva')
            .addSelect('mf.gran_total', 'gran_total')
            .addSelect(
                `CASE WHEN mf.fecha_factura IN ('1899-11-30', '0000-00-00') THEN mf.fecha_pago ELSE mf.fecha_factura END`,
                'fecha_efectiva',
            )
            .where('mf.rfc = :rfc', { rfc });

        if (texto) {
            query.andWhere('mf.concepto LIKE :texto', { texto: `%${texto}%` });
        }

        return query
            .orderBy('fecha_efectiva', 'DESC')
            .addOrderBy('mf.id', 'DESC')
            .limit(20)
            .getRawMany();
    }

    async deleteMovimiento(id: number) {
        const mov = await this.movimientoFinancieroRepo.findOne({ where: { id } });

        const resultado = await this.movimientoFinancieroRepo.manager.transaction(async (manager) => {
            await manager.delete(MovimientoFinancieroPago, { movimiento_id: id });
            return await manager.delete(MovimientoFinanciero, id);
        });

        // Borra archivos solo si el registro se eliminó correctamente
        if (mov) {
            for (const campo of ['archivo_factura', 'archivo_pago'] as const) {
                let nombres: string[] = [];
                try {
                    const parsed = JSON.parse(mov[campo] || '[]');
                    nombres = Array.isArray(parsed) ? parsed : [];
                } catch {
                    nombres = [];
                }
                for (const nombre of nombres) {
                    const ruta = join('./uploads/movimientos', basename(nombre)); // basename evita path traversal
                    try {
                        if (existsSync(ruta)) unlinkSync(ruta);
                    } catch (err) {
                        console.error(`No se pudo borrar ${ruta}:`, err);
                    }
                }
            }
        }

        await this.refrescarLeasingSiAplica(mov);
        await this.refrescarReporteSiAplica(mov);
        await this.refrescarSaldosSiAplica(mov);

        return resultado;
    }

    async getSaldo(anio: number, mes: number) {
        let where = `YEAR(fecha_factura) = ${anio}`;
        if (mes > 0) {
            where += ` AND MONTH(fecha_factura) = ${mes}`;
        }
        const sql = `
        SELECT 
            SUM(CASE WHEN tipo_movimiento_id = 1 THEN importe_sin_iva ELSE 0 END) AS ingresos,
            SUM(CASE WHEN tipo_movimiento_id = 2 THEN importe_sin_iva ELSE 0 END) AS egresos,
            SUM(CASE WHEN tipo_movimiento_id = 3 THEN importe_sin_iva ELSE 0 END) AS inversiones,
            SUM(CASE 
                WHEN tipo_movimiento_id = 1 THEN importe_sin_iva 
                WHEN tipo_movimiento_id = 2 THEN -importe_sin_iva 
                ELSE 0 
            END) AS saldo
        FROM movimientos_financieros 
        WHERE ${where}
    `;

        //  console.log('SQL getSaldo:', sql); // 👈 aquí lo ves en la consola del backend

        const result = await this.categoriasFinancierasRepo.query(sql);
        return {
            ingresos: result[0].ingresos || 0,
            egresos: result[0].egresos || 0,
            inversiones: result[0].inversiones || 0,
            saldo: result[0].saldo || 0
        };
    }

    getMetodosPago(): Promise<MetodoPago[]> {
        return this.metodosPagoRepository.find({ order: { nombre: 'ASC' } });
    }

    // ========== GUARDAR CON ORDEN + RENOMBRADO POR ID ==========
    // Asegúrate de tener este import arriba del archivo:
    // import { MovimientoFinancieroPago } from './movimiento-financiero-pago.entity';
    // (ajusta la ruta al nombre real de tu archivo)

    async guardaMovimiento(payload: any, files: { [key: string]: Express.Multer.File[] }) {

        // 0. Pago dividido: validar y limpiar payload (antes de tocar la BD)
        const pagos = this.parsearPagos(payload);
        payload.pago_dividido = pagos.length ? 1 : 0;
        if (pagos.length) payload.metodo_pago_id = pagos[0].metodo_pago_id;
        delete payload.pagos; // no es columna de la tabla

        // 1. Calcular orden automático del mes
        const [anioStr, mesStr] = (payload.fecha_pago || '').split('-');
        const anio = parseInt(anioStr, 10);
        const mes = parseInt(mesStr, 10);

        let maxOrden = 0;
        if (!isNaN(anio) && !isNaN(mes)) {
            const result = await this.movimientoFinancieroRepo.query(`
            SELECT COALESCE(MAX(orden), 0) as maxOrden 
            FROM movimientos_financieros 
            WHERE YEAR(fecha_pago) = ? AND MONTH(fecha_pago) = ?
        `, [anio, mes]);
            maxOrden = Number(result[0]?.maxOrden || 0);
        }
        payload.orden = maxOrden + 1;

        // 2. Guardar movimiento + partes de pago en UNA transacción
        //    (si algo falla, se hace rollback y no queda ningún registro huérfano)
        const guardado = await this.movimientoFinancieroRepo.manager.transaction(async (manager) => {
            const mov = await manager.save(
                manager.create(MovimientoFinanciero, payload),
            ) as any;

            if (pagos.length) {
                await manager.save(
                    pagos.map(p =>
                        manager.create(MovimientoFinancieroPago, {
                            movimiento_id: mov.id,
                            metodo_pago_id: p.metodo_pago_id,
                            importe: p.importe,
                        }),
                    ),
                );
            }
            return mov;
        });

        const id = guardado.id as number;

        // 3. Renombrar archivos: {id}_{nombre_original}
        const camposArchivo = ['archivo_factura', 'archivo_pago'];
        const nombresFinales: { [key: string]: string } = {};

        for (const campo of camposArchivo) {
            const archivosCampo = files?.[campo];
            if (!archivosCampo || !archivosCampo.length) continue;

            const nombres: string[] = [];
            for (const archivo of archivosCampo) {
                const nombreOriginal = Buffer.from(archivo.originalname, 'latin1').toString('utf8');
                const ext = extname(nombreOriginal);
                const base = basename(nombreOriginal, ext);
                const nuevoNombre = `${id}_${base}${ext}`;

                const rutaVieja = join('./uploads/movimientos', archivo.filename);
                const rutaNueva = join('./uploads/movimientos', nuevoNombre);

                try {
                    renameSync(rutaVieja, rutaNueva);
                    nombres.push(nuevoNombre);
                } catch (err) {
                    console.error(`Error renombrando ${campo}:`, err);
                    nombres.push(archivo.filename);
                }
            }
            nombresFinales[campo] = JSON.stringify(nombres);
        }

        // 4. Actualizar registro con nombres finales
        if (Object.keys(nombresFinales).length > 0) {
            await this.movimientoFinancieroRepo.update(id, nombresFinales);
            Object.assign(guardado, nombresFinales);
        }

        // 5. Caja chica (si aplica)
        if (
            Number(payload.tipo_movimiento_id) === 2 &&
            Number(payload.categoria_id) === 27
        ) {
            const cajaChica = this.movimientoCajaChicaRepo.create({
                fecha: payload.fecha_pago,
                concepto: payload.concepto,
                ingreso: payload.importe_sin_iva,
                gasto: 0,
                capturo: payload.razon_social,
                orden: 0
            });
            await this.movimientoCajaChicaRepo.save(cajaChica);
        }

        await this.refrescarLeasingSiAplica(payload);
        await this.refrescarReporteSiAplica(payload);
        await this.refrescarSaldosSiAplica(payload);

        return guardado;
    }

    async getMovimiento(id: number) {
        return this.movimientoFinancieroRepo.findOne({ where: { id } });
    }

    async getMovimientosPorCategoria(
        categoriaId: number,
        tipoMovimientoId: number,
        anio?: number,
        mes?: number,
    ) {
        let where = `m.categoria_id = ? AND m.tipo_movimiento_id = ?`;
        const params: any[] = [categoriaId, tipoMovimientoId];

        if (anio) {
            where += ` AND YEAR(m.fecha_factura) = ?`;
            params.push(anio);

            if (mes && mes > 0 && anio) {
                where += ` AND YEAR(m.fecha_factura) = ? AND MONTH(m.fecha_factura) = ?`;
                params.push(anio, mes);
            }
        }

        const sql = `
        SELECT m.*, mp.nombre AS metodo_pago
        FROM movimientos_financieros m
        LEFT JOIN metodos_pago mp ON mp.id = m.metodo_pago_id
        WHERE ${where}
        ORDER BY m.fecha_pago asc, m.fecha_factura ASC
    `;

        console.log('SQL getMovimientosPorCategoria:', this.armarSqlDebug(sql, params));

        return await this.movimientoFinancieroRepo.query(sql, params);
    }

    // Helper solo para debug - reemplaza los "?" con los valores reales
    private armarSqlDebug(sql: string, params: any[]): string {
        let i = 0;
        return sql.replace(/\?/g, () => {
            const valor = params[i++];
            if (valor === null || valor === undefined) return 'NULL';
            if (typeof valor === 'number') return String(valor);
            return `'${valor}'`; // strings y fechas entre comillas
        });
    }

    async updateOrden(id: number, orden: number): Promise<any> {
        return await this.movimientoFinancieroRepo.query(`
            UPDATE movimientos_financieros SET orden = ? WHERE id = ?
        `, [orden, id]);
    }

    async contarArchivosPorRfcYTipo(rfc: string, campo: string): Promise<number> {
        const rfcLimpio = (rfc || '').toUpperCase();
        const rows = await this.movimientoFinancieroRepo
            .createQueryBuilder('m')
            .select(`m.${campo}`, 'archivo')
            .where('m.rfc = :rfc', { rfc: rfcLimpio })
            .andWhere(`m.${campo} IS NOT NULL AND m.${campo} != ''`)
            .getRawMany();

        let total = 0;
        rows.forEach(r => {
            if (r.archivo) {
                try {
                    const arr = JSON.parse(r.archivo);
                    total += Array.isArray(arr) ? arr.length : 0;
                } catch {
                    // Fallback para registros viejos con coma
                    total += r.archivo.split(',').filter((x: string) => x.trim()).length;
                }
            }
        });
        return total;
    }

    async updateMovimiento(id: number, payload: any, files?: { [key: string]: Express.Multer.File[] }) {

        const pagos = this.parsearPagos(payload);
        payload.pago_dividido = pagos.length ? 1 : 0;
        if (pagos.length) payload.metodo_pago_id = pagos[0].metodo_pago_id;
        delete payload.pagos;

        const movimiento = await this.movimientoFinancieroRepo.findOne({ where: { id } });
        if (!movimiento) {
            throw new Error('Movimiento no encontrado');
        }

        const camposArchivo = ['archivo_factura', 'archivo_pago'];

        for (const campo of camposArchivo) {
            const key = campo.replace('archivo_', '');
            const actualesRaw = payload[`archivos_actuales_${key}`];

            // Archivos que el usuario decidió conservar (vienen como JSON desde el frontend)
            let actuales: string[] = [];
            if (actualesRaw) {
                try {
                    const parsed = JSON.parse(actualesRaw);
                    actuales = Array.isArray(parsed) ? parsed : [];
                } catch {
                    actuales = String(actualesRaw).split(',').map(x => x.trim()).filter(Boolean);
                }
            }

            // Archivos nuevos subidos en esta petición
            const archivosCampo = files?.[campo];
            const nombresNuevos: string[] = [];

            if (archivosCampo && archivosCampo.length) {
                for (const archivo of archivosCampo) {
                    const nombreOriginal = Buffer.from(archivo.originalname, 'latin1').toString('utf8');
                    const ext = extname(nombreOriginal);
                    const base = basename(nombreOriginal, ext);
                    const nuevoNombre = `${id}_${base}${ext}`;

                    const rutaVieja = join('./uploads/movimientos', archivo.filename);
                    const rutaNueva = join('./uploads/movimientos', nuevoNombre);

                    try {
                        renameSync(rutaVieja, rutaNueva);
                        nombresNuevos.push(nuevoNombre);
                    } catch (err) {
                        console.error(`Error renombrando ${campo}:`, err);
                        nombresNuevos.push(archivo.filename);
                    }
                }
            }

            // Combinar los que se conservaron + los nuevos, y guardar como JSON
            const combinados = [...actuales, ...nombresNuevos];
            payload[campo] = JSON.stringify(combinados);

            // Limpiar el campo auxiliar para que no se intente guardar en la tabla
            delete payload[`archivos_actuales_${key}`];
        }

        await this.movimientoFinancieroRepo.update(id, payload);

        await this.guardarPagos(id, pagos);

        // Refresca si el movimiento estaba ligado a un activo o si quedó
        // ligado con la edición (si se quitó el activo, también cambia el
        // archivo porque ese activo pierde un pago).
        if (
            this.activoDeMovimiento(movimiento) !== null ||
            this.activoDeMovimiento(payload) !== null
        ) {
            await this.maquinariaService.refrescarDriveArchivo('leasing');
            await this.maquinariaService.refrescarDriveArchivo('reporte');
        }

        // La hoja de Saldos también cambia si la factura era de banco o
        // quedó siéndolo con la edición (mismo criterio que el Leasing).
        if (this.esMovimientoBanco(movimiento) || this.esMovimientoBanco(payload)) {
            await this.bancosCajaChicaService.refrescarDrive();
        }

        return { ok: true };
    }

    private readonly SQL_ACTIVO = `
  SELECT a.id_maquinaria, a.numero_activo, a.numero_serie, a.descripcion,
         a.numero_de_contrato, a.plazo, a.id_tipo_de_adquisicion, b.marca,
         CASE a.id_tipo_de_adquisicion
           WHEN 1 THEN 'PROPIO' WHEN 2 THEN 'LEASING' WHEN 3 THEN 'ARRENDADA'
           ELSE 'DESCONOCIDO' END AS tipo_adquisicion,
         (SELECT COALESCE(MAX(m.numero_pago), 0) + 1
            FROM movimientos_financieros m
           WHERE m.activo_maquinaria_id = a.id_maquinaria) AS siguiente_pago
  FROM maquinaria a
  LEFT JOIN marcas b ON a.id_marca = b.id_marca
`;

    async buscarActivos(texto: string) {
        const like = `%${(texto || '').trim()}%`;
        return this.movimientoFinancieroRepo.query(
            `${this.SQL_ACTIVO}
     WHERE a.descripcion LIKE ? OR a.numero_serie LIKE ? OR a.numero_de_contrato LIKE ?
        OR b.marca LIKE ? OR CAST(a.numero_activo AS CHAR) LIKE ?
     ORDER BY a.numero_activo LIMIT 15`,
            [like, like, like, like, like],
        );
    }

    async getActivo(id: number) {
        const r = await this.movimientoFinancieroRepo.query(
            `${this.SQL_ACTIVO} WHERE a.id_maquinaria = ?`, [id],
        );
        return r[0] ?? null;
    }

async getPagosActivo(id: number) {
  return this.movimientoFinancieroRepo.query(
    `SELECT m.id, m.numero_pago,
            DATE_FORMAT(m.fecha_pago, '%Y-%m-%d') AS fecha_pago,
            m.concepto, m.importe_sin_iva,
            m.archivo_factura, m.archivo_pago,
            mp.nombre AS metodo_pago
       FROM movimientos_financieros m
       LEFT JOIN metodos_pago mp ON mp.id = m.metodo_pago_id
      WHERE m.activo_maquinaria_id = ?
      ORDER BY m.numero_pago DESC, m.fecha_pago DESC`,
    [id],
  );
}

    // FormData manda '' cuando no hay valor; la BD necesita NULL.
    // Solo se conserva el activo si es Egreso (2) + Maquinaria (19).
    private normalizarActivo(payload: any) {
        const aplica = Number(payload.tipo_movimiento_id) === 2 && Number(payload.categoria_id) === 19;
        const activoId = Number(payload.activo_maquinaria_id);
        const nPago = Number(payload.numero_pago);
        payload.activo_maquinaria_id = aplica && activoId > 0 ? activoId : null;
        payload.numero_pago = payload.activo_maquinaria_id && nPago > 0 ? nPago : null;
    }
}