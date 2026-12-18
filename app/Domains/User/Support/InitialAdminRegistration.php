<?php

namespace App\Domains\User\Support;

use App\Models\User;
use Illuminate\Support\Facades\DB;

final class InitialAdminRegistration
{
    public static function isAvailable(): bool
    {
        return User::query()->doesntExist()
            && (int) DB::table('admin_registration_locks')
                ->where('key', 'initial_admin')
                ->value('lock_version') === 0;
    }
}
