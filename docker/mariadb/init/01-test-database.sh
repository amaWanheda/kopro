#!/bin/sh
# Se ejecuta una sola vez, al crear el volumen. La imagen ya creó la base de la app
# y su usuario; aquí se agrega la base de pruebas y el permiso sobre `<base>_test*`
# (cada archivo de prueba crea y borra su propia base, p. ej. `kopro_test_ab12cd34`).
set -eu

mariadb -uroot -p"$MARIADB_ROOT_PASSWORD" <<SQL
CREATE DATABASE IF NOT EXISTS \`${MARIADB_DATABASE}_test\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
GRANT ALL PRIVILEGES ON \`${MARIADB_DATABASE}\_test%\`.* TO '${MARIADB_USER}'@'%';
FLUSH PRIVILEGES;
SQL
