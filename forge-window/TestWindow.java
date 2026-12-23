import net.minecraftforge.fml.earlydisplay.DisplayWindow;
import net.minecraftforge.fml.loading.*;
import net.minecraftforge.fml.loading.progress.*;
import org.lwjgl.glfw.GLFW;
import java.awt.*;
import java.awt.event.*;
import java.nio.file.*;
import javax.swing.*;
import java.util.concurrent.atomic.*;
public class TestWindow {
 public static void main(String[] args) {
   try { test(); System.exit(0); } catch(Throwable ex) {ex.printStackTrace();System.exit(1);}
 }
 static void test() throws Exception {
   FMLPaths.loadAbsolutePaths(Path.of(".").toAbsolutePath());
   FMLConfig.load();
   var window=new DisplayWindow();
   window.initialize(new String[]{"--fml.mcVersion","1.20.1","--fml.forgeVersion","47.4.10","--width","800","--height","450"});
   var early=StartupNotificationManager.addProgressBar("EARLY",0);
   early.label("Discovering mod files");
   var field=ImmediateWindowHandler.class.getDeclaredField("earlyProgress");
   field.setAccessible(true);field.set(null,early);
   AtomicInteger clicks=new AtomicInteger();
   JFrame frame=(JFrame)java.util.Arrays.stream(Frame.getFrames()).filter(Frame::isShowing).findFirst().orElseThrow();
   var panel=frame.getContentPane();
   EventQueue.invokeAndWait(()->panel.addMouseListener(new MouseAdapter(){
     public void mouseClicked(MouseEvent e){clicks.incrementAndGet();}
   }));
   new Thread(()->{
     try {
       for(int i=0;i<30;i++){
         int j=i;
         EventQueue.invokeLater(()->{
           if(j==4)frame.setSize(480,300);
           if(j==10)frame.setExtendedState(Frame.ICONIFIED);
           if(j==13)frame.setExtendedState(Frame.NORMAL);
           panel.dispatchEvent(new MouseEvent(panel,MouseEvent.MOUSE_CLICKED,System.currentTimeMillis(),0,55,55,1,false));
         });
         if(i==15){var bar=StartupNotificationManager.addProgressBar("Test",100);bar.label("Loading mods");bar.setAbsolute(56);}
         Thread.sleep(200);
       }
     }catch(Exception e){throw new RuntimeException(e);}
   }).start();
   Thread.sleep(6600);
   System.out.println("clicks="+clicks+" width="+frame.getWidth());
   if(clicks.get()!=30||frame.getWidth()!=480)throw new AssertionError();
   long id=window.setupMinecraftWindow(()->800,()->450,()->"Handoff test",()->0);
   GLFW.glfwPollEvents();
   EventQueue.invokeAndWait(()->{});
   if(frame.isDisplayable()||GLFW.glfwGetWindowAttrib(id,GLFW.GLFW_VISIBLE)==0)throw new AssertionError();
   System.out.println("GLFW handoff OK");
 }
}
