<?php

use App\Models\User;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;
use App\Domains\User\Jobs\CreateAdminUserJob;
use Illuminate\Validation\ValidationException;
use App\Domains\User\Requests\RegisterAdminRequest;

describe('Admin Registration', function () {
    it('redirects to admin registration if no users exist', function () {
        $response = $this->get('/');
        $response->assertInertia(fn ($page) => $page->component('auth/RegisterAdmin'));
    });

    it('does not redirect to admin registration if users exist', function () {
        User::factory()->create(['is_admin' => true]);
        $response = $this->get('/');
        $response->assertRedirect(route('login'));
    });

    it('registers an admin user via API', function () {
        $data = [
            'name' => 'Admin',
            'email' => 'admin@example.com',
            'password' => 'password123',
            'password_confirmation' => 'password123',
        ];
        $response = $this->postJson('/api/register-admin', $data);
        $response->assertCreated();
        $this->assertDatabaseHas('users', [
            'email' => 'admin@example.com',
            'is_admin' => true,
        ]);
    });

    it('rejects later API registration after the first account exists', function () {
        User::factory()->create(['is_admin' => true]);

        $response = $this->postJson('/api/register-admin', [
            'name' => 'Second Admin',
            'email' => 'second@example.com',
            'password' => 'password123',
            'password_confirmation' => 'password123',
        ]);

        $response->assertConflict();
        $this->assertDatabaseCount('users', 1);
    });

    it('serializes bootstrap attempts through the one-time database mutex', function () {
        expect(Schema::hasTable('admin_registration_locks'))->toBeTrue();
        expect(DB::table('admin_registration_locks')
            ->where('key', 'initial_admin')->value('lock_version'))->toBe(0);

        $this->postJson('/api/register-admin', [
            'name' => 'First Admin',
            'email' => 'first@example.com',
            'password' => 'password123',
            'password_confirmation' => 'password123',
        ])->assertCreated();

        expect(DB::table('admin_registration_locks')
            ->where('key', 'initial_admin')->value('lock_version'))->toBe(1);

        $this->postJson('/api/register-admin', [
            'name' => 'Concurrent Admin',
            'email' => 'second@example.com',
            'password' => 'password123',
            'password_confirmation' => 'password123',
        ])->assertConflict();

        $this->assertDatabaseCount('users', 1);
    });

    it('rejects an overlapping attempt after the mutex claim while the users table is still empty', function () {
        $overlapRejected = false;
        $interleaved = false;

        User::creating(function () use (&$overlapRejected, &$interleaved): void {
            if ($interleaved) {
                return;
            }

            $interleaved = true;
            expect(User::query()->exists())->toBeFalse();
            expect(DB::table('admin_registration_locks')->value('lock_version'))->toBe(1);

            $request = RegisterAdminRequest::create('/api/register-admin', 'POST', [
                'name' => 'Overlapping Admin',
                'email' => 'overlapping@example.com',
                'password' => 'password123',
                'password_confirmation' => 'password123',
            ]);

            try {
                (new CreateAdminUserJob($request))->handle();
            } catch (ValidationException) {
                $overlapRejected = true;
            }
        });

        $this->postJson('/api/register-admin', [
            'name' => 'Initial Admin',
            'email' => 'initial@example.com',
            'password' => 'password123',
            'password_confirmation' => 'password123',
        ])->assertCreated();

        expect($interleaved)->toBeTrue()
            ->and($overlapRejected)->toBeTrue();
        $this->assertDatabaseCount('users', 1);
    });

    it('does not reopen initial setup after the original administrator account is removed', function () {
        $this->postJson('/api/register-admin', [
            'name' => 'First Admin',
            'email' => 'first@example.com',
            'password' => 'password123',
            'password_confirmation' => 'password123',
        ])->assertCreated();

        User::query()->firstOrFail()->delete();

        $this->postJson('/api/register-admin', [
            'name' => 'Replacement Admin',
            'email' => 'replacement@example.com',
            'password' => 'password123',
            'password_confirmation' => 'password123',
        ])->assertConflict();

        $this->assertDatabaseCount('users', 0);
        auth()->logout();
        $this->get('/')->assertRedirect(route('login'));
        $this->get('/register-admin')->assertNotFound();
    });

    it('rejects bootstrap when a legacy ordinary account already exists without changing it', function () {
        $existing = User::factory()->create(['is_admin' => false]);

        $response = $this->postJson('/api/register-admin', [
            'name' => 'Admin',
            'email' => 'admin@example.com',
            'password' => 'password123',
            'password_confirmation' => 'password123',
        ]);

        $response->assertConflict();
        $this->assertDatabaseCount('users', 1);
        $this->assertDatabaseHas('users', ['id' => $existing->id, 'is_admin' => false]);
    });

    it('seals bootstrap during upgrade when accounts already exist without modifying them', function () {
        $existing = User::factory()->create(['is_admin' => true]);
        Schema::drop('admin_registration_locks');

        $migration = require database_path('migrations/2026_12_18_000001_create_admin_registration_locks_table.php');
        $migration->up();

        expect(DB::table('admin_registration_locks')
            ->where('key', 'initial_admin')->value('lock_version'))->toBe(1);
        $this->assertDatabaseHas('users', ['id' => $existing->id, 'is_admin' => true]);
    });
});
