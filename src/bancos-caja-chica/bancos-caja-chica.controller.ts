import { Controller, Get, Param, Post, Body } from '@nestjs/common';
import { BancosCajaChicaService } from './bancos.caja-chica.service';

@Controller('bancos-caja-chica')
export class BancosCajaChicaController {
    constructor(private readonly service: BancosCajaChicaService) { }

    // Mes que se está exportando a la hoja de Saldos (el que se fijó en
    // el modal de exportar; si no hay uno, el mes en curso).
    @Get('mes-exportacion')
    getMesExportacion() {
        return this.service.getMesExportacion();
    }

    @Get(':anio/:mes')
    getMes(@Param('anio') anio: number, @Param('mes') mes: number) {
        return this.service.getMes(anio, mes);
    }

    @Post('saldo/:anio/:mes')
    guardarSaldo(@Param('anio') anio: number, @Param('mes') mes: number, @Body() body: any) {
        return this.service.guardarSaldo(anio, mes, body);
    }

    @Post('cerrar/:anio/:mes')
    cerrarMes(@Param('anio') anio: number, @Param('mes') mes: number) {
        return this.service.cerrarMes(anio, mes);
    }

    // Escribe el mes en la hoja de Saldos Histórico de Drive (mismo formato del Excel).
    @Post('exportar-drive')
    exportarDrive(@Body() body: any) {
        return this.service.exportarDrive(body?.anio, body?.mes);
    }
}