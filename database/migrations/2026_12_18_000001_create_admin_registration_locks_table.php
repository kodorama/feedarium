<?php

use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Database\Migrations\Migration;

return new class extends Migration
{
    public function up(): void
    {
        Schema::create('admin_registration_locks', function (Blueprint $table): void {
            $table->string('key')->primary();
            $table->unsignedBigInteger('lock_version')->default(0);
        });

        DB::table('admin_registration_locks')->insert([
            'key' => 'initial_admin',
            'lock_version' => DB::table('users')->exists() ? 1 : 0,
        ]);
    }

    public function down(): void
    {
        Schema::dropIfExists('admin_registration_locks');
    }
};
