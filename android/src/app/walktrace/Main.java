package app.walktrace;

import android.Manifest.permission;
import android.app.Activity;
import android.content.*;
import android.content.pm.PackageManager;
import android.hardware.*;
import android.net.wifi.*;
import android.os.*;
import android.view.*;
import android.webkit.*;
import org.json.*;
import java.security.MessageDigest;
import java.util.*;
import java.io.*;
import java.net.*;
import java.nio.charset.StandardCharsets;
import java.util.concurrent.*;

public class Main extends Activity implements SensorEventListener {
    private WebView ui;
    private SensorManager motion;
    private WifiManager wifi;
    private final Handler main = new Handler(Looper.getMainLooper());
    private String token = "", id;
    private boolean radio, locating, listening, active;
    private double heading;
    private boolean hasHeading;
    private long startNs, lastSample;
    private final Map<String,Long> seen = new HashMap<>();
    private final ExecutorService sender = Executors.newSingleThreadExecutor();
    private volatile DatagramSocket channel;
    private String hub;
    private String exporting;

    @Override public void onCreate(Bundle saved) {
        super.onCreate(saved);
        motion = getSystemService(SensorManager.class);
        wifi = getApplicationContext().getSystemService(WifiManager.class);
        ui = new WebView(this);
        ui.setOnApplyWindowInsetsListener((v,insets)->{
            v.setPadding(insets.getSystemWindowInsetLeft(),insets.getSystemWindowInsetTop(),
                    insets.getSystemWindowInsetRight(),insets.getSystemWindowInsetBottom());
            return insets;
        });
        setContentView(ui);
        WebSettings settings=ui.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
        settings.setBlockNetworkLoads(true);
        ui.setWebViewClient(new WebViewClient(){
            @Override public boolean shouldOverrideUrlLoading(WebView v, WebResourceRequest r){return true;}
        });
        ui.addJavascriptInterface(new Bridge(),"WalkTrace");
        try(InputStream in=getAssets().open("index.html"); ByteArrayOutputStream data=new ByteArrayOutputStream()){
            byte[] buf=new byte[8192];
            int n;
            while((n=in.read(buf))!=-1)data.write(buf,0,n);
            ui.loadDataWithBaseURL("https://walktrace.invalid/",data.toString("UTF-8"),"text/html","UTF-8",null);
        } catch(IOException e){throw new IllegalStateException(e);}
    }
    final class Bridge {
        @JavascriptInterface public void command(String raw) {
            main.post(()->{
                try {
                    JSONObject c=new JSONObject(raw);
                    String type=c.getString("type");
                    if("export".equals(type)&&token.isEmpty()){
                        exporting=c.getString("walk");
                        Intent target=new Intent(Intent.ACTION_CREATE_DOCUMENT);
                        target.addCategory(Intent.CATEGORY_OPENABLE);
                        target.setType("application/octet-stream");
                        target.putExtra(Intent.EXTRA_TITLE,"route.walktrace");
                        try{startActivityForResult(target,3);}
                        catch(ActivityNotFoundException e){exporting=null;ui.evaluateJavascript("window.walkExportFailed()",null);}
                        return;
                    }
                    if("send".equals(type)){
                        if(!token.isEmpty() && token.equals(c.optString("token")) && !hub.isEmpty())
                            send(hub,c.getString("packet"));
                        return;
                    }
                    stopSession();
                    if(!active||!("start".equals(type)||"radio".equals(type)))return;
                    token=c.getString("token");id=c.getString("id");radio=c.optBoolean("radio");
                    hub=c.optString("hub","");
                    locating="radio".equals(type);
                    startNs=SystemClock.elapsedRealtimeNanos();
                    hasHeading=false;lastSample=0;seen.clear();
                    ArrayList<String> ask=new ArrayList<>();
                    if(!locating && !granted(permission.ACTIVITY_RECOGNITION))ask.add(permission.ACTIVITY_RECOGNITION);
                    if(radio && !granted(permission.ACCESS_FINE_LOCATION)){
                        ask.add(permission.ACCESS_FINE_LOCATION);ask.add(permission.ACCESS_COARSE_LOCATION);
                    }
                    if(ask.isEmpty())startSession();
                    else requestPermissions(ask.toArray(new String[0]),1);
                } catch(JSONException e){stopSession();}
            });
        }
    }
    @Override protected void onActivityResult(int code,int status,Intent data){
        super.onActivityResult(code,status,data);
        if(code!=3)return;
        final String walk=exporting;
        exporting=null;
        if(status!=RESULT_OK||data==null||data.getData()==null||walk==null)return;
        new Thread(()->{
            try(OutputStream stream=getContentResolver().openOutputStream(data.getData())){
                if(stream==null)throw new IOException();
                stream.write(walk.getBytes(StandardCharsets.UTF_8));
            }catch(IOException|SecurityException e){
                main.post(()->{if(!isDestroyed())ui.evaluateJavascript("window.walkExportFailed()",null);});
            }
        },"WalkTrace export").start();
    }
    private void send(String host,String packet){
        if(packet.length()>1024||!host.matches("[0-9.]{7,15}"))return;
        sender.execute(()->{
            try{
                DatagramSocket socket=channel;
                if(socket==null){
                    InetAddress address=InetAddress.getByName(host);
                    if(!address.isSiteLocalAddress())return;
                    socket=new DatagramSocket();
                    socket.connect(address,4200);
                    channel=socket;
                    final DatagramSocket source=socket;
                    new Thread(()->receive(source),"WalkTrace acknowledgements").start();
                }
                byte[] bytes=packet.getBytes(StandardCharsets.US_ASCII);
                socket.send(new DatagramPacket(bytes,bytes.length));
            }catch(IOException|SecurityException ignored){}
        });
    }
    private void receive(DatagramSocket source){
        while(!source.isClosed()){
            try {
                DatagramPacket p=new DatagramPacket(new byte[1024],1024);
                source.receive(p);
                String data=new String(p.getData(),0,p.getLength(),StandardCharsets.US_ASCII);
                main.post(()->{if(channel==source)emit("ack","packet",data);});
            }catch(IOException|SecurityException e){return;}
        }
    }
    private boolean granted(String name){return checkSelfPermission(name)==PackageManager.PERMISSION_GRANTED;}
    @Override public void onRequestPermissionsResult(int code,String[] names,int[] results) {
        super.onRequestPermissionsResult(code,names,results);
        if(code==1 && !token.isEmpty() && active)startSession();
    }
    private void emit(String kind,Object... fields){
        if(token.isEmpty())return;
        try{
            JSONObject message=new JSONObject().put("kind",kind).put("token",token);
            for(int i=0;i<fields.length;i+=2)message.put((String)fields[i],fields[i+1]);
            ui.evaluateJavascript("window.walkEvent("+message+")",null);
        }catch(JSONException ignored){}
    }
    private void startSession(){
        ui.setKeepScreenOn(true);
        if(!locating){
            Sensor compass=motion.getDefaultSensor(Sensor.TYPE_ROTATION_VECTOR);
            Sensor steps=motion.getDefaultSensor(Sensor.TYPE_STEP_DETECTOR);
            if(steps==null||!granted(permission.ACTIVITY_RECOGNITION)||
               !motion.registerListener(this,steps,SensorManager.SENSOR_DELAY_NORMAL)){
                emit("note","message","Step sensor unavailable. Use Step and turn buttons.");
            } else {
                boolean automatic=compass!=null && motion.registerListener(this,compass,SensorManager.SENSOR_DELAY_UI);
                emit("auto","compass",automatic);
            }
        }
        if(!radio)return;
        if(wifi==null||!granted(permission.ACCESS_FINE_LOCATION)||!wifi.isWifiEnabled()){
            emit("note","message","Wi-Fi samples unavailable. Enable Wi-Fi and precise location to use this feature.");
            return;
        }
        IntentFilter filter=new IntentFilter(WifiManager.SCAN_RESULTS_AVAILABLE_ACTION);
        if(Build.VERSION.SDK_INT>=33)registerReceiver(results,filter,Context.RECEIVER_NOT_EXPORTED);
        else registerReceiver(results,filter);
        listening=true;
        request.run();
    }
    private final Runnable request=new Runnable(){
        @Override public void run(){
            if(!listening)return;
            try{
                if(!wifi.startScan())emit("note","message","Waiting for an updated Wi-Fi scan.");
            }catch(SecurityException e){emit("note","message","Wi-Fi scan unavailable.");}
            main.postDelayed(this,31000);
        }
    };
    private final BroadcastReceiver results=new BroadcastReceiver(){
        @Override public void onReceive(Context context,Intent intent){
            if(!listening||!intent.getBooleanExtra(WifiManager.EXTRA_RESULTS_UPDATED,false))return;
            try{
                long now=SystemClock.elapsedRealtimeNanos()/1000;
                List<ScanResult> rs=wifi.getScanResults();
                long newest=0;
                for(ScanResult r:rs)if(r.timestamp<=now)newest=Math.max(newest,r.timestamp);
                if(newest<=lastSample||newest*1000<=startNs||now-newest>1500000)return;
                JSONObject values=new JSONObject();
                for(ScanResult r:rs){
                    if(r.BSSID==null||r.timestamp*1000<=startNs||r.timestamp>now||
                       newest-r.timestamp>500000||seen.getOrDefault(r.BSSID,0L)>=r.timestamp||
                       r.level>=0||r.level< -110)continue;
                    byte[] bytes=MessageDigest.getInstance("SHA-256").digest((id+r.BSSID).getBytes("UTF-8"));
                    String alias=android.util.Base64.encodeToString(bytes,0,12,android.util.Base64.URL_SAFE|android.util.Base64.NO_WRAP);
                    values.put(alias,r.level);seen.put(r.BSSID,r.timestamp);
                }
                if(values.length()>0){
                    lastSample=newest;
                    emit("radio","t",(newest*1000-startNs)/1e9,"now",(now*1000-startNs)/1e9,"values",values);
                }
            }catch(Exception e){emit("note","message","Unable to read updated signal measurements.");}
        }
    };
    @Override public void onSensorChanged(SensorEvent e){
        if(token.isEmpty()||e.timestamp<startNs)return;
        if(e.sensor.getType()==Sensor.TYPE_ROTATION_VECTOR){
            float[] rotation=new float[9],angles=new float[3];
            SensorManager.getRotationMatrixFromVector(rotation,e.values);
            SensorManager.getOrientation(rotation,angles);
            heading=angles[0];hasHeading=true;
        }else if(e.sensor.getType()==Sensor.TYPE_STEP_DETECTOR){
            emit("step","t",(e.timestamp-startNs)/1e9,"yaw",hasHeading?heading:JSONObject.NULL);
        }
    }
    @Override public void onAccuracyChanged(Sensor sensor,int accuracy){}
    private void stopSession(){
        if(!sender.isShutdown())sender.execute(()->{
            if(channel!=null)channel.close();
            channel=null;
        });
        main.removeCallbacks(request);
        if(listening){unregisterReceiver(results);listening=false;}
        motion.unregisterListener(this);ui.setKeepScreenOn(false);token="";seen.clear();
    }
    @Override protected void onStart(){super.onStart();active=true;}
    @Override protected void onStop(){
        active=false;
        if(!token.isEmpty()){emit("ended");stopSession();}
        super.onStop();
    }
    @Override protected void onDestroy(){stopSession();sender.shutdown();ui.destroy();super.onDestroy();}
}
