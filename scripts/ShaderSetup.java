import java.nio.file.*;
import com.euphoriapatches.euphoria_patcher.services.*;
import com.euphoriapatches.euphoria_patcher.util.ModLoaderSpecifics;
import static com.euphoriapatches.euphoria_patcher.EuphoriaPatcher.*;

public class ShaderSetup {
    public static void main(String[] args) throws Exception {
        Path output = Files.createDirectories(Path.of("output").toAbsolutePath());
        ModLoaderSpecifics.setInstance(new ModLoaderSpecifics() {
            public String getInstanceName() { return FORGE; }
            public Path getShaderpacksPath() { return output; }
            public Path getConfigDirectory() { return output.resolve("config"); }
            public boolean serverCheck() { return false; }
            public String getCurrentDimension() { return "minecraft:overworld"; }
            public boolean isCurrentDimensionInMappings() { return false; }
            public boolean setClipboard(String text) { return false; }
        });
        var names = new ShaderNamingService(BRAND_NAME, PATCH_NAME, VERSION, PATCH_VERSION, COMMON_LOCATION, SHADER_MYFILE_LOCATION, output, null);
        var patcher = new ShaderPatchingService(PATCH_NAME, PATCH_VERSION, COMMON_LOCATION, output, names);
        for (String file : args) {
            var info = new ShaderDetector.ShaderInfo();
            info.baseFile = Path.of(file).toAbsolutePath();
            info.styleReimagined = file.contains("Reimagined");
            info.styleUnbound = !info.styleReimagined;
            if (!patcher.processAndPatchShaders(info, Files.createTempDirectory(output, "temp")))
                throw new IllegalStateException(file);
        }
    }
}
