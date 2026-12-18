<?php

it('does not register a user-list API route', function () {
    $this->getJson('/api/users')->assertNotFound();
});
