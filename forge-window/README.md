# NotYourSpace · Forge 47.4.10

На Windows видимая заставка работает в Swing. Forge создаёт скрытое окно GLFW на своём потоке и получает его обратно в конце setupMinecraftWindow. Для диагностики можно вернуть исходный режим через JVM-флаг -Dnys.originalSplash=true. На других системах сохраняется исходное окно.

## Пересборка

Используйте JDK 17 или 21. Исходный JAR с атласом Orbit находится в коммите b7bb87a в electron/fmlearlydisplay-1.20.1-47.4.10-nys.jar. SHA-256 исходника — 540147b5bcd5a51182cfb29816720eca7394db45c0fd6889f129f2f0827acca6.

Из корня репозитория в PowerShell, указав в $lib путь к libraries установленного Forge, а в $base путь к исходному JAR, выполните команды в новой папке сборки.

~~~powershell
$pkg = 'net/minecraftforge/fml/earlydisplay'
$cp = "$lib/org/ow2/asm/asm/9.8/asm-9.8.jar;$lib/org/ow2/asm/asm-tree/9.8/asm-tree-9.8.jar;$lib/net/minecraftforge/fmlloader/1.20.1-47.4.10/fmlloader-1.20.1-47.4.10.jar;$lib/org/lwjgl/lwjgl-glfw/3.3.1/lwjgl-glfw-3.3.1.jar"
$out = 'electron/fmlearlydisplay-1.20.1-47.4.10-nys.jar'
New-Item -ItemType Directory release/patch
tar -xf $base -C release/patch "$pkg/DisplayWindow.class"
javac -encoding UTF-8 --release 17 -cp $cp -d release/patch forge-window/Patch.java forge-window/LoadingPanel.java
java -cp "release/patch;$cp" Patch "release/patch/$pkg/DisplayWindow.class"
Copy-Item $base $out
jar uf $out -C release/patch net
Get-FileHash $out
~~~

Обновите SHA-256 в electron/minecraft.cjs. Для проверки скомпилируйте TestWindow.java и запустите в пустой рабочей папке с новым JAR и библиотеками Forge 47.4.10 в classpath. Тест использует Java 17 и OpenGL. Он останавливает главный поток на 6,6 с, посылает события мыши в Swing, меняет размеры окна, сворачивает его и проверяет передачу окна GLFW.
