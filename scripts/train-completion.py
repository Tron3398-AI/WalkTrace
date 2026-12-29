"""Train RGB-D gap completion from simulated scan lines. CPU only, no camera data."""
from pathlib import Path
import json
import torch
from torch import nn

torch.manual_seed(2809)
torch.set_num_threads(2)
n = 180000
def rand():
    return torch.rand(n)
def signed():
    return 2 * rand() - 1

# Two measured endpoints around an unobserved ray. Some have a second
# measurement behind them and some have aligned RGB or another camera.
a, b = (rand()*7).floor()+1, (rand()*7).floor()+1
distance = 400+rand()*3800
slope = signed()*0.013
edge = (rand()<0.48).float()
step = edge * signed()*(40+rand()*260)
corner = (rand()<0.17).float()*signed()*28
boundary = (a+b)*rand()-a
def profile(x):
    return distance/(1+x*slope)+step*(x>boundary).float()+corner*(x-boundary).relu()
noise = 2 + 15*rand()
left = profile(-a)+signed()*noise
right = profile(b)+signed()*noise
prev = profile(-a-1)+signed()*noise
nxt = profile(b+1)+signed()*noise
target = profile(torch.zeros(n))
denom = a+b
plane = denom/(b/left+a/right)
limit = 15 + 0.012*torch.minimum(left,right)
valid = (left>200)&(right>200)&(left<6000)&(right<6000)&((left-right).abs()<limit*6)
p = (rand()>0.23).float()
q = (rand()>0.23).float()
camera = (rand()>0.55).float()
support = (rand()>0.62).float()
prior = torch.where(rand()<0.8,target+signed()*15,torch.where(rand()<0.5,left,right)+signed()*35)
albedo = 50+130*rand()
offset = torch.where(rand()<0.74,edge*signed()*180,signed()*140)
variation = 3+rand()*46
def intensity(x):
    return (albedo+offset*(x>boundary).float()+signed()*variation).clamp(0,255)
c1,c2,c3 = intensity(-a),intensity(b),intensity(torch.zeros(n))
s = (right-left)/denom
features = torch.stack([
    denom/12, (a-b)/denom, (right-left)/limit,
    (left-prev-s)*p/limit, (nxt-right-s)*q/limit, p, q,
    (c1-c2).abs()/65, (c1-c3).abs()*camera/65, (c2-c3).abs()*camera/65,
    camera, (prior-plane)*support/limit, support,
],1).clamp(-6,6)
safe = ((target-plane).abs()<limit*0.68).float()
residual = (target-plane)/limit
rows=torch.cat([features,safe[:,None],residual[:,None]],1)[valid]
train,test=rows[:-12000],rows[-12000:]
net=nn.Sequential(nn.Linear(13,20),nn.ReLU(),nn.Linear(20,12),nn.ReLU(),nn.Linear(12,2))
optimizer=torch.optim.AdamW(net.parameters(),lr=0.006)
for epoch in range(28):
    for batch in train[torch.randperm(len(train))].split(1024):
        score,delta=net(batch[:,:13]).unbind(1)
        loss=nn.functional.binary_cross_entropy_with_logits(score,batch[:,13])
        loss+=((delta-batch[:,14].clamp(-0.65,0.65)).square()*batch[:,13]).mean()
        optimizer.zero_grad()
        loss.backward()
        optimizer.step()
    if epoch==19:
        optimizer.param_groups[0]['lr']=0.001
with torch.no_grad():
    conf,delta=net(test[:,:13]).unbind(1)
    keep=conf.sigmoid()>=0.90
    print('train',len(train),'test',len(test),'accepted',keep.sum().item(),
          'within range',test[keep,13].mean().item())
    weights=[]
    for layer in net:
        if isinstance(layer,nn.Linear):
            w=torch.cat([layer.weight,layer.bias[:,None]],dim=1)
            weights.append([[round(v,6) for v in row] for row in w.tolist()])
    dest=Path(__file__).resolve().parents[1]/'hub/completion-weights.json'
    dest.write_text('[\n'+',\n'.join('[\n'+',\n'.join(json.dumps(r) for r in m)+'\n]' for m in weights)+'\n]\n')
