# Шейдеры NotYourSpace

Обычные ZIP и папки с подкаталогом shaders попадают в выпуск при публикации сборки. Личные файлы настроек из корня shaderpacks не публикуются. ItsNotYourSpace-Shaders-Proto77.zip уже входит в выпуск №4.

Дополнительные шесть вариантов устанавливаются перед запуском. В electron/shaders.cjs закреплены версии, размеры и SHA-256 исходных архивов Modrinth. Исходники Complementary и сгенерированные Euphoria не выгружаются в репозиторий сборки. Для обновления этих пакетов меняйте версии и проверяйте новые источники отдельно. Лаунчер пропускает существующие пакеты с тем же именем. Для замены пакета с изменённым содержимым используйте новое имя версии.

## Сборка

Загрузите в рабочую папку исходные архивы Complementary r5.7.1 и EuphoriaPatcher 1.8.6 для Forge по ссылкам из electron/shaders.cjs. Проверьте SHA-256. В папке автора должны находиться HTFC4, NYS-Combat-Orbit-1.zip и четыре пресета. После npm install из корня репозитория выполните команды с JDK 17 или 21. Переменные $cache и $packs задают папку исходных архивов и папку shaderpacks автора.

~~~powershell
node scripts/shader-patches.cjs $cache $packs
javac --release 17 -encoding UTF-8 -cp "$cache/EuphoriaPatcher-1.8.6-r5.7.1-forge.jar" -d $cache scripts/ShaderSetup.java
jar cf electron/ShaderSetup.jar -C $cache ShaderSetup.class -C $cache 'ShaderSetup$1.class'
~~~

Проверяйте установку с чистым кэшем, повторный запуск и сохранение личных настроек. Сравнивайте содержимое архивов по файлам. EuphoriaPatcher генерирует текущие строки об обновлениях отдельно от исходного кода шейдеров.
