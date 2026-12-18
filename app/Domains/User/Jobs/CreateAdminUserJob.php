<?php

namespace App\Domains\User\Jobs;

use App\Models\User;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Hash;
use Illuminate\Validation\ValidationException;
use App\Domains\User\Requests\RegisterAdminRequest;

final class CreateAdminUserJob
{
    public function __construct(
        private readonly RegisterAdminRequest $request,
    ) {}

    public function handle(): User
    {
        return DB::transaction(function (): User {
            // Claim the one-time bootstrap row with a compare-and-swap update.
            // The transaction makes this atomic on both PostgreSQL and SQLite;
            // the zero-row result rejects a concurrent or previously used claim.
            $lockUpdated = DB::table('admin_registration_locks')
                ->where('key', 'initial_admin')
                ->where('lock_version', 0)
                ->update(['lock_version' => 1]);

            if ($lockUpdated !== 1) {
                throw ValidationException::withMessages([
                    'register' => 'Administrator registration is only available during initial setup.',
                ]);
            }

            if (User::query()->exists()) {
                throw ValidationException::withMessages([
                    'register' => 'Administrator registration is only available during initial setup.',
                ]);
            }

            return User::query()->create([
                'name' => $this->request->string('name')->toString(),
                'email' => $this->request->string('email')->toString(),
                'password' => Hash::make($this->request->string('password')->toString()),
                'is_admin' => true,
            ]);
        }, attempts: 5);
    }
}
