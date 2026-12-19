import { Module } from '@nestjs/common';
import { AdminController, AdminMfaController, ConfigController } from './admin.controller';
import { AdminService } from './admin.service';

@Module({ controllers: [AdminMfaController, AdminController, ConfigController], providers: [AdminService], exports: [AdminService] })
export class AdminModule {}
