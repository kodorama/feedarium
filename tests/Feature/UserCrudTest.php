<?php

use App\Models\User;

describe('User CRUD', function () {
    it('keeps unsupported user API and page routes unreachable', function () {
        $admin = User::factory()->create(['is_admin' => true]);
        $this->actingAs($admin);

        $this->getJson('/api/users')->assertNotFound();
        $this->postJson('/api/users', [])->assertNotFound();
        $this->putJson('/api/users/1', [])->assertNotFound();
        $this->deleteJson('/api/users/1')->assertNotFound();

        $this->get('/users')->assertNotFound();
        $this->get('/users/create')->assertNotFound();
        $this->get('/users/1/edit')->assertNotFound();
    });

    it('blocks retained ordinary accounts from administrator application routes without changing the account', function () {
        $legacyUser = User::factory()->create(['is_admin' => false]);
        $token = $legacyUser->createToken('legacy')->plainTextToken;

        $this->withHeader('Authorization', 'Bearer '.$token)
            ->getJson('/api/feeds')->assertForbidden();

        $this->actingAs($legacyUser)->get('/feeds')->assertForbidden();

        $this->assertDatabaseHas('users', ['id' => $legacyUser->id, 'is_admin' => false]);
    });
});
