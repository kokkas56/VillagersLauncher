import java.nio.file.*;
import org.objectweb.asm.*;
import org.objectweb.asm.tree.*;

public class Patch implements Opcodes {
    public static void main(String[] args) throws Exception {
        Path file=Path.of(args[0]);
        ClassNode node=new ClassNode();
        new ClassReader(Files.readAllBytes(file)).accept(node,0);
        String panel="net/minecraftforge/fml/earlydisplay/LoadingPanel";
        int start=0,end=0;
        for (MethodNode m:node.methods) for (AbstractInsnNode ins:m.instructions.toArray()) {
            if (m.name.equals("initWindow") && ins instanceof MethodInsnNode call && call.name.equals("glfwShowWindow")) {
                call.owner=panel;
                call.name="showEarly";
                start++;
            }
            if (m.name.equals("setupMinecraftWindow") && ins.getOpcode()==LRETURN) {
                m.instructions.insertBefore(ins,new InsnNode(DUP2));
                m.instructions.insertBefore(ins,new MethodInsnNode(INVOKESTATIC,panel,"handoff","(J)V",false));
                end++;
            }
        }
        if (start!=1 || end!=1) throw new IllegalStateException("Unexpected Forge version");
        ClassWriter writer=new ClassWriter(ClassWriter.COMPUTE_MAXS);
        node.accept(writer);
        Files.write(file,writer.toByteArray());
    }
}
