"use client";

import { useState, useEffect } from 'react';
import { db, auth } from '@/lib/firebase';
import { collection, addDoc, getDocs, deleteDoc, doc, updateDoc, setDoc, getDoc, runTransaction, query, where, writeBatch } from 'firebase/firestore'; 
import { onAuthStateChanged } from 'firebase/auth';
import { useRouter } from 'next/navigation';
import { Toaster, toast } from 'react-hot-toast';

// 防止浮點數運算誤差的數值四捨五入工具
const roundMoney = (val) => Math.round((Number(val) || 0) * 100) / 100;

const PREFERRED_ORDER = ['R1', 'R2', 'R3', 'R4', 'R5', 'W1', 'W2', 'W3', 'W4', 'W5', 'P1', 'P2', 'P3', 'P4', 'P5', 'SCALP', 'SCALP_PROD'];

const getSortedCodes = (labelsObj) => {
  const keys = Object.keys(labelsObj || {});
  return keys.sort((a, b) => {
    const indexA = PREFERRED_ORDER.indexOf(a);
    const indexB = PREFERRED_ORDER.indexOf(b);
    
    if (indexA !== -1 && indexB !== -1) return indexA - indexB;
    if (indexA !== -1) return -1;
    if (indexB !== -1) return 1;

    if (a.startsWith('R') && !b.startsWith('R')) return -1;
    if (!a.startsWith('R') && b.startsWith('R')) return 1;
    if (a.startsWith('W') && !b.startsWith('W')) return -1;
    if (!a.startsWith('W') && b.startsWith('W')) return 1;

    return a.localeCompare(b);
  });
};

export default function AdminManagePage() {
  const [activeTab, setActiveTab] = useState('services'); 
  const [list, setList] = useState([]);
  const [categories, setCategories] = useState([]); 
  const [packagesList, setPackagesList] = useState([]); 
  const [templatesList, setTemplatesList] = useState([]); 
  const [branchesList, setBranchesList] = useState([]); 
  
  const [registeredStaff, setRegisteredStaff] = useState([]); 
  const [isCustomStaff, setIsCustomStaff] = useState(false);

  const [loading, setLoading] = useState(false);
  const [authLoading, setAuthLoading] = useState(true); 
  const [currentUserRole, setCurrentUserRole] = useState(null); 

  const [editingId, setEditingId] = useState(null);
  const [expandedGroups, setExpandedGroups] = useState({});
  const router = useRouter();

  const [newLabelCode, setNewLabelCode] = useState('');
  const [newLabelName, setNewLabelName] = useState('');

  // 舊制套票盤點狀態
  const [anomalyList, setAnomalyList] = useState([]);
  const [scanning, setScanning] = useState(false);
  const [fixPackageId, setFixPackageId] = useState('');

  // T-Point 到期批量歸零工具狀態
  const [pointCutoffDate, setPointCutoffDate] = useState('2026-12-01');
  const [pointResetPreview, setPointResetPreview] = useState([]);
  const [scanningPoints, setScanningPoints] = useState(false);
  const [executingPointReset, setExecutingPointReset] = useState(false);
  const [configuredPointRate, setConfiguredPointRate] = useState(100);

  const defaultLabels = {
    R1: 'R1 R CUT', R2: 'R2 R COLOR', R3: 'R3 R PERM', R4: 'R4 R TREATMENT',
    W1: 'W1 W CUT', W2: 'W2 W COLOR', W3: 'W3 W PERM', W4: 'W4 W TREATMENT',
    P1: 'P1 SALE', P2: 'P2 HELEN', P3: 'P3 京/SHI', P4: 'P4 AYUN', P5: 'P5 MIYA', 
    SCALP: '頭皮療程', SCALP_PROD: '頭皮產品'
  };
  const [globalLabels, setGlobalLabels] = useState(defaultLabels);

  const defaultCommissions = {
    R1: { deduct: 0, percent: 0, isFixed: false, fixedAmount: 0 }, R2: { deduct: 0, percent: 0, isFixed: false, fixedAmount: 0 }, R3: { deduct: 0, percent: 0, isFixed: false, fixedAmount: 0 }, R4: { deduct: 0, percent: 0, isFixed: false, fixedAmount: 0 },
    W1: { deduct: 0, percent: 0, isFixed: false, fixedAmount: 0 }, W2: { deduct: 0, percent: 0, isFixed: false, fixedAmount: 0 }, W3: { deduct: 0, percent: 0, isFixed: false, fixedAmount: 0 }, W4: { deduct: 0, percent: 0, isFixed: false, fixedAmount: 0 },
    P1: { deduct: 0, percent: 0, isFixed: false, fixedAmount: 0 }, P2: { deduct: 0, percent: 0, isFixed: false, fixedAmount: 0 }, P3: { deduct: 0, percent: 0, isFixed: false, fixedAmount: 0 }, P4: { deduct: 0, percent: 0, isFixed: false, fixedAmount: 0 }, P5: { deduct: 0, percent: 0, isFixed: false, fixedAmount: 0 },
    SCALP: { deduct: 0, percent: 0, isFixed: false, fixedAmount: 0 }, SCALP_PROD: { deduct: 0, percent: 0, isFixed: false, fixedAmount: 0 }
  };

  const defaultPresets = {
    "A 級師傅": { W1: { deduct: 20, percent: 35 }, W2: { deduct: 0, percent: 28 }, W3: { deduct: 0, percent: 32 }, R1: { deduct: 0, percent: 60 }, R2: { deduct: 0, percent: 0 }, R3: { deduct: 0, percent: 0 }, P1: { deduct: 0, percent: 20 }, P2: { deduct: 0, percent: 25 }, P3: { deduct: 0, percent: 18 }, P4: { deduct: 0, percent: 15 }, P5: { deduct: 0, percent: 35 }, SCALP: { deduct: 0, percent: 25 } },
    "B 級師傅": { W1: { deduct: 20, percent: 35 }, W2: { deduct: 0, percent: 24.5 }, W3: { deduct: 0, percent: 28 }, R1: { deduct: 20, percent: 50 }, R2: { deduct: 0, percent: 35 }, R3: { deduct: 0, percent: 0 }, P1: { deduct: 0, percent: 20 }, P2: { deduct: 0, percent: 25 }, P3: { deduct: 0, percent: 18 }, P4: { deduct: 0, percent: 15 }, P5: { deduct: 0, percent: 35 }, SCALP: { deduct: 0, percent: 25 } },
    "C 級師傅": { W1: { deduct: 20, percent: 35 }, W2: { deduct: 0, percent: 22.75 }, W3: { deduct: 0, percent: 26.25 }, R1: { deduct: 20, percent: 50 }, R2: { deduct: 0, percent: 32.5 }, R3: { deduct: 0, percent: 0 }, P1: { deduct: 0, percent: 20 }, P2: { deduct: 0, percent: 25 }, P3: { deduct: 0, percent: 18 }, P4: { deduct: 0, percent: 15 }, P5: { deduct: 0, percent: 35 }, SCALP: { deduct: 0, percent: 25 } },
    "D 級師傅": { W1: { deduct: 20, percent: 35 }, W2: { deduct: 0, percent: 24.5 }, W3: { deduct: 0, percent: 28 }, R1: { deduct: 0, percent: 50 }, R2: { deduct: 0, percent: 0 }, R3: { deduct: 0, percent: 0 }, P1: { deduct: 0, percent: 35 }, P2: { deduct: 0, percent: 35 }, P3: { deduct: 0, percent: 35 }, P4: { deduct: 0, percent: 35 }, P5: { deduct: 0, percent: 35 }, SCALP: { deduct: 0, percent: 25 } },
    "E 級助理": { W1: { deduct: 0, percent: 70 }, W2: { deduct: 0, percent: 70 }, W3: { deduct: 0, percent: 70 }, R1: { deduct: 0, percent: 70 }, R2: { deduct: 0, percent: 70 }, R3: { deduct: 0, percent: 70 }, P1: { deduct: 0, percent: 10 }, P2: { deduct: 0, percent: 10 }, P3: { deduct: 0, percent: 10 }, P4: { deduct: 0, percent: 10 }, P5: { deduct: 0, percent: 10 }, SCALP: { deduct: 0, percent: 10 } },
    "F 級助理": { W1: { deduct: 0, percent: 70 }, W2: { deduct: 0, percent: 60 }, W3: { deduct: 0, percent: 60 }, R1: { deduct: 0, percent: 70 }, R2: { deduct: 0, percent: 60 }, R3: { deduct: 0, percent: 60 }, P1: { deduct: 0, percent: 10 }, P2: { deduct: 0, percent: 10 }, P3: { deduct: 0, percent: 10 }, P4: { deduct: 0, percent: 10 }, P5: { deduct: 0, percent: 10 }, SCALP: { deduct: 0, percent: 10 } }
  };

  const initialForm = { 
    name: '', price: '', category: '', title: '', content: '', 
    expiry: '', points: '', icon: '', tag: '', threshold: '', discount: '', 
    quantity: '', upgradeBonus: '', giftPackageName: '', validityDays: 365, dollarsPerPoint: 100,
    commissionCode: 'W1', templateId: '', templateName: '', 
    commissions: JSON.parse(JSON.stringify({ ...defaultCommissions, bonusTier: { enabled: false, threshold: 3000, triggerCodes: [], bonusRules: defaultCommissions } })), 
    branch: '', phoneNumber: '+852', commissionLabels: defaultLabels,
    sortWeight: 0, isAssistant: false,
    enableCrossBranch: true
  };
  const [formData, setFormData] = useState(initialForm);

  const promoEmojiList = ['🎁', '🔥', '✨', '📢', '📅', '🎉', '⚡', '🏆'];
  const salonEmojiList = ['🧴', '💆‍♀️', '💆‍♂️', '✂️', '✨', '💧', '🌿', '👑', '🎀', '💅', '🛍️', '🎁'];

  const menuGroups = [
    { title: "🛍️ 營運與商品定價", items: [{ id: 'services', label: '服務定價', icon: '💇‍♂️' }, { id: 'categories', label: '分類設定', icon: '🏷️' }, { id: 'packages', label: '套票與次數券', icon: '🎫' }] },
    { title: "👑 會員與行銷模組", items: [{ id: 'tiers', label: '會員等級與升級', icon: '👑' }, { id: 'rewards', label: '積分換領商城', icon: '🎁' }, { id: 'promos', label: '前台網頁公告', icon: '📢' }] },
    { title: "⚙️ 系統與全局設定", items: [{ id: 'branches', label: '門店管理', icon: '📍' }, { id: 'staff', label: '髮型師與專屬拆帳', icon: '✂️' }, { id: 'templates', label: '抽成模板管理', icon: '💰' }, { id: 'settings', label: '系統全局參數', icon: '⚙️' }, { id: 'tools', label: '數據盤點與修復', icon: '🛠️' }] } 
  ];

  useEffect(() => {
    const unsubscribe = onAuthStateChanged(auth, async (user) => {
      if (!user) return router.push('/login');
      try {
        const docSnap = await getDoc(doc(db, 'users', user.uid));
        if (docSnap.exists()) {
          const role = String(docSnap.data().role || 'member').toLowerCase();
          setCurrentUserRole(role);
          if (['member', 'reception', 'staff'].includes(role)) {
            toast.error(`⛔ 權限不足：您的身分 (${role}) 無法進入 CMS 管理中心`);
            router.push(role === 'member' ? '/dashboard' : '/admin/pos');
            return;
          }
        }
      } catch (error) { console.error(error); } finally { setAuthLoading(false); }
    });
    return () => unsubscribe();
  }, [router]);

  useEffect(() => {
    if (currentUserRole && !['member', 'reception', 'staff'].includes(currentUserRole)) {
       fetchData(); fetchCategories(); fetchPackages(); fetchTemplates(); fetchRegisteredStaff(); fetchBranches(); fetchSettingsConfig();
       setExpandedGroups({}); 
    }
  }, [activeTab, currentUserRole]);

  const fetchSettingsConfig = async () => {
    try {
      const snap = await getDoc(doc(db, 'settings', 'global_config'));
      if (snap.exists()) {
        const sData = snap.data();
        if (sData.commissionLabels) setGlobalLabels(sData.commissionLabels);
        if (Number(sData.dollarsPerPoint) > 0) setConfiguredPointRate(Number(sData.dollarsPerPoint));
      }
    } catch(e) {}
  };

  const fetchData = async () => {
    if (activeTab === 'tools') return; 
    setLoading(true);
    try {
      const querySnapshot = await getDocs(collection(db, activeTab));
      const data = querySnapshot.docs.map(doc => ({ id: doc.id, ...doc.data() }));
      
      if (activeTab === 'tiers') data.sort((a, b) => Number(b.threshold) - Number(a.threshold));
      if (['services', 'packages', 'categories'].includes(activeTab)) data.sort((a, b) => (Number(b.sortWeight) || 0) - (Number(a.sortWeight) || 0));
      
      if (activeTab === 'settings') {
        const settingsDoc = data.find(d => d.id === 'global_config');
        if (settingsDoc) {
          setFormData({
            ...initialForm,
            validityDays: settingsDoc.validityDays || 365,
            dollarsPerPoint: Number(settingsDoc.dollarsPerPoint) > 0 ? Number(settingsDoc.dollarsPerPoint) : 100,
            commissionLabels: settingsDoc.commissionLabels || defaultLabels
          });
        } else {
          setFormData({
            ...initialForm,
            validityDays: 365,
            dollarsPerPoint: 100,
            commissionLabels: defaultLabels,
            name: '全局系統參數'
          });
        }
      }
      setList(data);
    } catch(e) { console.error(e); }
    setLoading(false);
  };

  const fetchCategories = async () => {
    try { const snap = await getDocs(collection(db, 'categories')); setCategories(snap.docs.map(doc => ({ id: doc.id, ...doc.data() }))); } catch(e) { console.error(e); }
  };
  const fetchPackages = async () => {
    try { const snap = await getDocs(collection(db, 'packages')); setPackagesList(snap.docs.map(d => ({ id: d.id, ...d.data() }))); } catch(e) { console.error(e); }
  };
  const fetchTemplates = async () => {
    try { const snap = await getDocs(collection(db, 'templates')); setTemplatesList(snap.docs.map(d => ({ id: d.id, ...d.data() }))); } catch(e) { console.error(e); }
  };
  const fetchBranches = async () => {
    try { const snap = await getDocs(collection(db, 'branches')); setBranchesList(snap.docs.map(d => ({ id: d.id, ...d.data() }))); } catch(e) { console.error(e); }
  };

  const fetchRegisteredStaff = async () => {
    try {
      const snap = await getDocs(collection(db, 'users'));
      const staffNames = snap.docs.map(doc => doc.data()).filter(u => ['staff', 'manager'].includes(u.role) && u.name).map(u => u.name);
      setRegisteredStaff([...new Set(staffNames)]);
    } catch (e) { console.error(e); }
  };

  const initDefaultTemplates = async () => {
    setLoading(true);
    const toastId = toast.loading("正在為您強制更新預設抽成模板...");
    try {
      for (const [name, comms] of Object.entries(defaultPresets)) {
        const existing = templatesList.find(t => t.name === name);
        if (existing) { await updateDoc(doc(db, 'templates', existing.id), { commissions: comms, updatedAt: new Date().toISOString() }); } 
        else { await addDoc(collection(db, 'templates'), { name: name, commissions: comms, createdAt: new Date().toISOString() }); }
      }
      toast.success("預設模板已強制覆蓋更新完成！", { id: toastId });
      fetchTemplates(); fetchData(); 
    } catch (e) { toast.error("更新失敗", { id: toastId }); } finally { setLoading(false); }
  };

  // ==============================================================
  // 掃描並預覽：將指定日期之前的舊 T-Point 歸零
  // ==============================================================
  const scanExpiredPoints = async () => {
    if (!pointCutoffDate) return toast.error("請先選擇保留起算日期");
    setScanningPoints(true);
    setPointResetPreview([]);
    try {
      const cutoffISO = `${pointCutoffDate}T00:00:00`;

      const qRecentTx = query(collection(db, 'transactions'), where('timestamp', '>=', cutoffISO));
      const txSnap = await getDocs(qRecentTx);

      const postCutoffDelta = {};
      const addDelta = (userId, phone, delta) => {
        if (!delta) return;
        const cleanPhone = phone ? phone.replace('+852', '') : '';
        if (userId) postCutoffDelta[userId] = roundMoney((postCutoffDelta[userId] || 0) + delta);
        if (cleanPhone) postCutoffDelta[`P_${cleanPhone}`] = roundMoney((postCutoffDelta[`P_${cleanPhone}`] || 0) + delta);
      };

      const txByCheckout = {};
      txSnap.docs.forEach(d => {
        const tx = d.data();
        const groupKey = `${tx.userId || tx.phoneNumber}_${tx.timestamp}`;
        if (!txByCheckout[groupKey]) txByCheckout[groupKey] = [];
        txByCheckout[groupKey].push(tx);
      });

      Object.values(txByCheckout).forEach(group => {
        let cashPaidItemsTotal = 0;
        let pointsDeductedInGroup = 0;
        let hasExplicitMemberCashPoints = false;
        let sampleTx = group[0];

        group.forEach(tx => {
          if (tx.type === 'topup') {
            addDelta(tx.userId, tx.phoneNumber, Number(tx.pointsAdded || 0));
          } else if (tx.type === 'member_cash') {
            if (tx.pointsAdded !== undefined) {
              hasExplicitMemberCashPoints = true;
              addDelta(tx.userId, tx.phoneNumber, Number(tx.pointsAdded || 0));
            } else {
              cashPaidItemsTotal = roundMoney(cashPaidItemsTotal + Number(tx.amount || 0));
            }
          } else if (tx.type === 'deduct_points') {
            pointsDeductedInGroup = roundMoney(pointsDeductedInGroup + Number(tx.pointsDeducted || 0));
          } else if (tx.type === 'admin_adjustment') {
            addDelta(tx.userId, tx.phoneNumber, Number(tx.pointsAdded || 0));
          }
        });

        // 向下相容尚未寫入 pointsAdded 的舊版 member_cash 單據
        if (!hasExplicitMemberCashPoints && cashPaidItemsTotal > 0) {
          const netCash = Math.max(0, roundMoney(cashPaidItemsTotal - pointsDeductedInGroup));
          const earnedFromCash = Math.floor(netCash / (configuredPointRate || 100));
          addDelta(sampleTx.userId, sampleTx.phoneNumber, earnedFromCash);
        }
        if (pointsDeductedInGroup > 0) {
          addDelta(sampleTx.userId, sampleTx.phoneNumber, -pointsDeductedInGroup);
        }
      });

      const usersSnap = await getDocs(collection(db, 'users'));
      const previewList = [];

      usersSnap.docs.forEach(d => {
        const u = d.data();
        if (u.role !== 'member') return;

        const currentPts = roundMoney(u.points || 0);
        if (currentPts <= 0) return;

        const cleanPhone = u.phoneNumber ? u.phoneNumber.replace('+852', '') : '';
        const netAfterCutoff = postCutoffDelta[d.id] !== undefined
          ? postCutoffDelta[d.id]
          : (cleanPhone && postCutoffDelta[`P_${cleanPhone}`] !== undefined ? postCutoffDelta[`P_${cleanPhone}`] : 0);

        const keepPts = Math.min(currentPts, Math.max(0, roundMoney(netAfterCutoff)));
        const deductPts = roundMoney(currentPts - keepPts);

        if (deductPts > 0) {
          previewList.push({
            id: d.id,
            name: u.name || '未命名客戶',
            phoneNumber: u.phoneNumber || '無電話',
            branch: u.branch || 'ALL',
            tDollarBalance: roundMoney(u.tDollarBalance || 0),
            currentPts,
            keepPts,
            deductPts
          });
        }
      });

      previewList.sort((a, b) => b.deductPts - a.deductPts);
      setPointResetPreview(previewList);

      if (previewList.length === 0) {
        toast.success("掃描完成：沒有需要歸零的舊積分！");
      } else {
        const totalToClear = previewList.reduce((acc, item) => acc + item.deductPts, 0);
        toast.success(`掃描完成：共 ${previewList.length} 位會員需清零，總計 ${totalToClear.toLocaleString()} PTS`);
      }
    } catch (e) {
      console.error(e);
      toast.error("掃描失敗：" + e.message);
    } finally {
      setScanningPoints(false);
    }
  };

  // 執行批量歸零（已修復 currentUserRole 權限判斷變數）
  const executePointReset = async () => {
    if (currentUserRole !== 'admin') return toast.error("⛔ 權限不足：僅限老闆操作");
    if (pointResetPreview.length === 0) return;

    const totalClearPts = Math.round(pointResetPreview.reduce((acc, item) => acc + item.deductPts, 0));
    const isConfirm = window.confirm(
      `⚠️ 批量積分歸零確認\n\n` +
      `規則：保留 ${pointCutoffDate} 起新增積分，其餘舊積分全部歸零。\n` +
      `受影響會員數：${pointResetPreview.length} 位\n` +
      `總計清零積分：${totalClearPts.toLocaleString()} PTS\n\n` +
      `此操作無法一鍵還原，確定要執行嗎？`
    );
    if (!isConfirm) return;

    setExecutingPointReset(true);
    const toastId = toast.loading(`正在批量歸零 ${pointResetPreview.length} 位會員積分...`);

    try {
      const chunkSize = 200;
      const nowISO = new Date().toISOString();

      for (let i = 0; i < pointResetPreview.length; i += chunkSize) {
        const chunk = pointResetPreview.slice(i, i + chunkSize);
        const batch = writeBatch(db);

        chunk.forEach(member => {
          const userRef = doc(db, 'users', member.id);
          batch.update(userRef, { points: member.keepPts });

          const txRef = doc(collection(db, 'transactions'));
          batch.set(txRef, {
            userId: member.id,
            phoneNumber: member.phoneNumber || '未提供號碼',
            branch: member.branch || 'ALL',
            type: 'admin_adjustment',
            pointsAdded: -member.deductPts,
            tDollarAdded: 0,
            balanceAfter: member.tDollarBalance,
            adminId: auth.currentUser?.uid || 'system',
            operatorName: 'Admin (系統批量結算)',
            note: `${pointCutoffDate} 前舊積分到期歸零`,
            timestamp: nowISO
          });
        });

        await batch.commit();
      }

      await addDoc(collection(db, 'audit_logs'), {
        module: 'points_expiration',
        action: 'batch_reset_expired_points',
        cutoffDate: pointCutoffDate,
        affectedMembersCount: pointResetPreview.length,
        totalPointsCleared: totalClearPts,
        timestamp: nowISO,
        adminName: currentUserRole
      });

      toast.success(`✅ 批量歸零完成！已處理 ${pointResetPreview.length} 位會員，共清零 ${totalClearPts.toLocaleString()} PTS。`, { id: toastId, duration: 6000 });
      setPointResetPreview([]);
    } catch (e) {
      console.error(e);
      toast.error("批量歸零失敗：" + e.message, { id: toastId });
    } finally {
      setExecutingPointReset(false);
    }
  };

  const scanAnomalies = async () => {
    setScanning(true);
    try {
      const q = query(collection(db, 'transactions'), where('type', '==', 'topup'));
      const txSnap = await getDocs(q);
      const suspiciousData = {}; 
      
      txSnap.docs.forEach(d => {
          const data = d.data();
          const amt = Number(data.tDollarAdded) || Number(data.amountPaidHKD) || 0;
          if (amt >= 3000) {
              if (data.phoneNumber) {
                  if (!suspiciousData[data.phoneNumber]) suspiciousData[data.phoneNumber] = [];
                  suspiciousData[data.phoneNumber].push({ amount: amt, timestamp: data.timestamp });
              }
          }
      });

      const usersSnap = await getDocs(collection(db, 'users'));
      const anomalies = [];
      usersSnap.docs.forEach(d => {
          const u = d.data();
          if (suspiciousData[u.phoneNumber]) {
              const hasPackage = Object.keys(u.packageBalances || {}).length > 0;
              if (!hasPackage) {
                  anomalies.push({ id: d.id, ...u, historyTxs: suspiciousData[u.phoneNumber] });
              }
          }
      });
      
      setAnomalyList(anomalies);
      if (anomalies.length === 0) toast.success("掃描完成：未發現異常舊客資料！");
      else toast.success(`掃描完成：發現 ${anomalies.length} 筆可能異常紀錄`);
    } catch (e) {
      toast.error("掃描失敗：" + e.message);
    }
    setScanning(false);
  };

  const handleFixAnomaly = async (user) => {
    if (!fixPackageId) return toast.error("請先在上方選擇要【補發的目標套票】方案！");
    const pkg = packagesList.find(p => p.id === fixPackageId);
    if (!pkg) return;

    const deductAmt = Number(pkg.price);

    if (!window.confirm(`【系統無痕轉移】\n確定要修復客戶 ${user.name || user.phoneNumber} 的資料嗎？\n\n執行動作：\n1. 從 T-Dollar 現金餘額扣除 $${deductAmt}\n2. 發放獨立套票【${pkg.name}】共 ${pkg.quantity} 次\n\n※ 此操作僅轉移資料架構，不產生任何業績流水。`)) return;

    const toastId = toast.loading("修復轉移中...");
    try {
        const userRef = doc(db, 'users', user.id);
        await runTransaction(db, async (tx) => {
            const uDoc = await tx.get(userRef);
            const currentData = uDoc.data();
            
            let newBalance = roundMoney((Number(currentData.tDollarBalance) || 0) - deductAmt);
            if (newBalance < 0) newBalance = 0; 

            let currentPkgs = currentData.packageBalances || {};
            let newGrids = (currentPkgs[pkg.name] || 0) + Number(pkg.quantity);

            tx.update(userRef, {
                tDollarBalance: newBalance,
                packageBalances: { ...currentPkgs, [pkg.name]: newGrids }
            });

            tx.set(doc(collection(db, "audit_logs")), {
                module: "data_migration",
                action: "fix_old_package_anomaly",
                customerPhone: user.phoneNumber,
                deductedTDollar: deductAmt,
                addedPackage: pkg.name,
                addedGrids: pkg.quantity,
                timestamp: new Date().toISOString(),
                adminName: currentUserRole
            });
        });
        toast.success(`修復成功！已將 ${user.phoneNumber} 轉移至新架構。`, { id: toastId });
        setAnomalyList(prev => prev.filter(u => u.id !== user.id));
    } catch (e) {
        toast.error("修復失敗：" + e.message, { id: toastId });
    }
  };

  const handleSave = async (e) => {
    e.preventDefault();
    setLoading(true);
    try {
      if (['staff', 'settings', 'templates', 'branches'].includes(activeTab) && currentUserRole !== 'admin') {
         throw new Error("權限不足：僅老闆可修改此設定");
      }

      let dataToSave = { ...formData };
      const dynamicValidCodes = Object.keys(globalLabels);
      
      if (['services', 'packages'].includes(activeTab)) {
        if (!dynamicValidCodes.includes(dataToSave.commissionCode)) {
           dataToSave.commissionCode = 'W1'; 
        }
      }

      if (activeTab === 'settings') {
         const parsedRate = Number(dataToSave.dollarsPerPoint) > 0 ? Number(dataToSave.dollarsPerPoint) : 100;
         await setDoc(doc(db, 'settings', 'global_config'), { 
           validityDays: Number(dataToSave.validityDays), 
           dollarsPerPoint: parsedRate,
           commissionLabels: dataToSave.commissionLabels, 
           updatedAt: new Date().toISOString() 
         }, { merge: true });
         setGlobalLabels(dataToSave.commissionLabels);
         setConfiguredPointRate(parsedRate);
         toast.success("系統參數、T-Point 比例與標籤更新成功！");
      } else {
        if (editingId) {
          await setDoc(doc(db, activeTab, editingId), { ...dataToSave, updatedAt: new Date().toISOString() }, { merge: true });
          toast.success("更新成功！");
        } else {
          await addDoc(collection(db, activeTab), { ...dataToSave, createdAt: new Date().toISOString() });
          toast.success("新增成功！");
        }
      }
      
      setFormData({...initialForm, commissionCode: 'W1'}); 
      
      setEditingId(null); setIsCustomStaff(false); fetchData();
      if (activeTab === 'categories') fetchCategories();
      if (activeTab === 'templates') fetchTemplates();
      if (activeTab === 'branches') fetchBranches(); 
    } catch (error) { toast.error(error.message || "儲存失敗"); } finally { setLoading(false); }
  };

  const handleAddLabel = () => {
    if (!newLabelCode || !newLabelName) return toast.error("請輸入代碼與名稱！");
    const upperCode = newLabelCode.toUpperCase().trim();
    if (formData.commissionLabels[upperCode]) return toast.error("此代碼已經存在！");
    
    setFormData(prev => ({
      ...prev,
      commissionLabels: { ...prev.commissionLabels, [upperCode]: newLabelName.trim() }
    }));
    setNewLabelCode('');
    setNewLabelName('');
    toast.success("標籤已加入清單，請記得點擊最下方【儲存全局設定】");
  };

  const handleRemoveLabel = (code) => {
    if (Object.keys(defaultLabels).includes(code)) {
      return toast.error("系統預設標籤無法刪除！");
    }
    if (!confirm(`確定要刪除標籤 ${code} 嗎？\n注意：這不會修改已經綁定此標籤的歷史帳單。`)) return;

    const updatedLabels = { ...formData.commissionLabels };
    delete updatedLabels[code];
    setFormData(prev => ({ ...prev, commissionLabels: updatedLabels }));
  };

  const startEdit = (item) => {
    setEditingId(item.id);
    let safeCode = item.commissionCode;
    
    const initCommissions = item.commissions ? JSON.parse(JSON.stringify(item.commissions)) : JSON.parse(JSON.stringify(defaultCommissions));
    if (!initCommissions.bonusTier) {
      initCommissions.bonusTier = { enabled: false, threshold: 3000, triggerCodes: [], bonusRules: JSON.parse(JSON.stringify(defaultCommissions)) };
    }

    setFormData({ 
      ...initialForm, 
      ...item, 
      commissionCode: safeCode || 'W1', 
      commissions: initCommissions, 
      phoneNumber: item.phoneNumber || '+852', 
      sortWeight: item.sortWeight || 0,
      isAssistant: item.isAssistant || false,
      enableCrossBranch: item.enableCrossBranch !== false
    });
    if (item.name && !registeredStaff.includes(item.name) && activeTab === 'staff') { setIsCustomStaff(true); } 
    else { setIsCustomStaff(false); }
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const handleDelete = async (id) => {
    if (['staff', 'settings', 'templates', 'branches'].includes(activeTab) && currentUserRole !== 'admin') return toast.error("權限不足：僅老闆可刪除此設定");
    if (!window.confirm("確定刪除？")) return;
    await deleteDoc(doc(db, activeTab, id)); toast.success("已刪除"); 
    if (editingId === id) { setEditingId(null); setFormData({...initialForm, commissionCode: 'W1'}); setIsCustomStaff(false); }
    fetchData();
    if (activeTab === 'templates') fetchTemplates();
    if (activeTab === 'branches') fetchBranches();
  };

  const applyTemplate = (templateId) => {
    const selectedTemplate = templatesList.find(t => t.id === templateId);
    if (selectedTemplate) {
      const safeComms = JSON.parse(JSON.stringify(selectedTemplate.commissions));
      setFormData({ ...formData, templateId: templateId, templateName: selectedTemplate.name, commissions: safeComms });
      toast.success(`已載入【${selectedTemplate.name}】數值！請務必點擊下方「儲存」按鈕！`);
    } else { setFormData({ ...formData, templateId: templateId, templateName: '' }); }
  };

  const updateCommission = (code, field, value, isBonus = false) => {
    const parsedValue = field === 'isFixed' ? Boolean(value) : Number(value);
    
    if (isBonus) {
      setFormData({ 
        ...formData, 
        templateName: '', 
        commissions: { 
          ...formData.commissions, 
          bonusTier: {
            ...formData.commissions.bonusTier,
            bonusRules: {
              ...formData.commissions.bonusTier.bonusRules,
              [code]: { ...formData.commissions.bonusTier.bonusRules[code], [field]: parsedValue }
            }
          }
        } 
      });
    } else {
      setFormData({ 
        ...formData, 
        templateName: '', 
        commissions: { 
          ...formData.commissions, 
          [code]: { ...formData.commissions[code], [field]: parsedValue } 
        } 
      });
    }
  };

  const toggleBonusTriggerCode = (code) => {
    const currentCodes = formData.commissions?.bonusTier?.triggerCodes || [];
    let newCodes;
    if (currentCodes.includes(code)) {
      newCodes = currentCodes.filter(c => c !== code);
    } else {
      newCodes = [...currentCodes, code];
    }
    
    setFormData({
      ...formData,
      commissions: {
        ...formData.commissions,
        bonusTier: { ...formData.commissions.bonusTier, triggerCodes: newCodes }
      }
    });
  };

  const toggleGroup = (groupName) => {
    setExpandedGroups(prev => ({ ...prev, [groupName]: prev[groupName] === true ? false : true }));
  };

  const addPromoEmoji = (emoji) => {
    setFormData({ ...formData, title: formData.title + emoji });
  };

  const renderMatrixEditor = () => {
    const sortedCodes = getSortedCodes(globalLabels);
    const isBonusEnabled = formData.commissions?.bonusTier?.enabled;
    
    return (
      <div className="col-span-2 pt-6 border-t border-gray-800 space-y-8">
        <div>
          <div className="flex justify-between items-center mb-4">
            <h3 className="text-sm font-bold text-white flex items-center gap-2"><i className="fa-solid fa-calculator text-[#D4AF37]"></i> 基礎拆帳參數設定</h3>
            <span className="text-[10px] text-gray-500 bg-white/5 px-3 py-1 rounded-full">依據門市規定設定提成算法</span>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
            {sortedCodes.map(code => {
              const isFixed = formData.commissions?.[code]?.isFixed || false;
              
              return (
              <div key={code} className={`bg-gray-900/50 p-4 rounded-2xl border flex flex-col gap-2 transition-colors ${isBonusEnabled ? 'border-gray-800 opacity-70' : 'border-[#D4AF37]/30 shadow-lg'}`}>
                 <div className="flex justify-between items-center mb-2">
                   <span className="text-[10px] font-bold text-gray-400 uppercase tracking-widest">{globalLabels[code] ? `${code} - ${globalLabels[code]}` : code}</span>
                   
                   <button
                     type="button"
                     onClick={() => updateCommission(code, 'isFixed', !isFixed)}
                     className={`text-[9px] px-2 py-0.5 rounded border font-bold tracking-widest transition-colors ${isFixed ? 'bg-blue-500/20 text-blue-400 border-blue-500/30' : 'bg-gray-800 text-gray-400 border-gray-600'}`}
                   >
                     {isFixed ? '模式: 固定金額' : '模式: 比例抽成'}
                   </button>
                 </div>
                 
                 {isFixed ? (
                    <div className="flex items-center gap-2 animate-fade-in">
                       <div className="flex-1 relative">
                         <span className="absolute left-3 top-2.5 text-blue-500 text-xs font-bold">$</span>
                         <input type="number" inputMode="decimal" className="w-full bg-black border border-blue-500/30 p-2.5 pl-8 rounded-lg text-white outline-none text-sm focus:border-blue-400 transition-colors font-bold" value={formData.commissions?.[code]?.fixedAmount || 0} onChange={e => updateCommission(code, 'fixedAmount', e.target.value)} placeholder="輸入發放獎金" />
                       </div>
                    </div>
                 ) : (
                    <div className="flex items-center gap-2 animate-fade-in">
                       <div className="flex-1 relative">
                         <span className="absolute left-3 top-2.5 text-gray-500 text-xs">扣 $</span>
                         <input type="number" inputMode="decimal" className="w-full bg-black border border-white/10 p-2.5 pl-10 rounded-lg text-white outline-none text-sm focus:border-red-500 transition-colors" value={formData.commissions?.[code]?.deduct || 0} onChange={e => updateCommission(code, 'deduct', e.target.value)} />
                       </div>
                       <span className="text-gray-600"><i className="fa-solid fa-xmark"></i></span>
                       <div className="flex-1 relative">
                         <input type="number" inputMode="decimal" step="0.1" className="w-full bg-black border border-white/10 p-2.5 pr-8 rounded-lg text-white outline-none text-sm focus:border-green-500 transition-colors text-right font-bold" value={formData.commissions?.[code]?.percent || 0} onChange={e => updateCommission(code, 'percent', e.target.value)} />
                         <span className="absolute right-3 top-2.5 text-green-500 text-xs font-bold">%</span>
                       </div>
                    </div>
                 )}
              </div>
            )})}
          </div>
        </div>

        <div className={`p-6 rounded-[32px] border-2 transition-all duration-500 ${isBonusEnabled ? 'bg-indigo-900/20 border-indigo-500/50 shadow-[0_0_30px_rgba(99,102,241,0.15)]' : 'bg-black/30 border-gray-800'}`}>
          <div className="flex items-center justify-between mb-6 border-b border-white/10 pb-4">
             <div>
                <h3 className={`text-lg font-black flex items-center gap-2 ${isBonusEnabled ? 'text-indigo-400' : 'text-gray-500'}`}>
                  <i className="fa-solid fa-bolt-lightning"></i> 階梯式抽成門檻 (Bonus Tier)
                </h3>
                <p className="text-[10px] text-gray-400 mt-1 uppercase tracking-widest">當月指定項目營收達標後，自動切換至新抽成模式</p>
             </div>
             
             <label className="relative inline-flex items-center cursor-pointer">
               <input 
                 type="checkbox" 
                 className="sr-only peer" 
                 checked={isBonusEnabled || false}
                 onChange={e => setFormData({
                   ...formData, 
                   commissions: { ...formData.commissions, bonusTier: { ...(formData.commissions?.bonusTier || {}), enabled: e.target.checked } }
                 })}
               />
               <div className="w-11 h-6 bg-gray-700 peer-focus:outline-none rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-gray-300 after:border after:rounded-full after:h-5 after:w-5 after:transition-all peer-checked:bg-indigo-500"></div>
             </label>
          </div>

          {isBonusEnabled && (
            <div className="space-y-6 animate-fade-in">
              <div className="bg-black/50 p-4 rounded-xl border border-indigo-500/30">
                 <label className="text-[10px] font-bold text-indigo-300 uppercase tracking-widest block mb-2">1. 設定當月觸發門檻金額 (HKD)</label>
                 <div className="relative max-w-xs">
                   <span className="absolute left-4 top-3.5 text-gray-400 font-bold">$</span>
                   <input 
                     type="number" 
                     className="w-full bg-black border border-white/10 p-3 pl-8 rounded-lg text-white font-mono text-lg outline-none focus:border-indigo-400 transition-colors"
                     value={formData.commissions?.bonusTier?.threshold || 0}
                     onChange={e => setFormData({...formData, commissions: {...formData.commissions, bonusTier: {...formData.commissions.bonusTier, threshold: Number(e.target.value)}}})}
                   />
                 </div>
              </div>

              <div>
                 <label className="text-[10px] font-bold text-indigo-300 uppercase tracking-widest block mb-3">2. 選擇哪些項目算入這 $ {(formData.commissions?.bonusTier?.threshold || 0).toLocaleString()} 的進度？ (可複選)</label>
                 <div className="flex flex-wrap gap-2">
                    {sortedCodes.map(code => {
                      const isSelected = (formData.commissions?.bonusTier?.triggerCodes || []).includes(code);
                      return (
                        <button
                          key={`trigger-${code}`}
                          type="button"
                          onClick={() => toggleBonusTriggerCode(code)}
                          className={`px-3 py-1.5 rounded-full text-[10px] font-bold tracking-widest transition-colors border ${isSelected ? 'bg-indigo-600 text-white border-indigo-400 shadow-[0_0_10px_rgba(99,102,241,0.5)]' : 'bg-gray-900 text-gray-400 border-gray-700 hover:border-gray-500'}`}
                        >
                          {code}
                        </button>
                      );
                    })}
                 </div>
              </div>

              <div className="pt-4 border-t border-indigo-500/20">
                 <label className="text-[10px] font-bold text-indigo-300 uppercase tracking-widest block mb-3">3. 達標後，適用以下【全新抽成比例】</label>
                 <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
                  {sortedCodes.map(code => {
                    const isFixed = formData.commissions?.bonusTier?.bonusRules?.[code]?.isFixed || false;
                    
                    return (
                    <div key={`bonus-${code}`} className="bg-indigo-950/30 p-4 rounded-2xl border border-indigo-500/20 flex flex-col gap-2">
                       <div className="flex justify-between items-center mb-2">
                         <span className="text-[10px] font-bold text-indigo-300 uppercase tracking-widest">{globalLabels[code] ? `${code} - ${globalLabels[code]}` : code}</span>
                         <button
                           type="button"
                           onClick={() => updateCommission(code, 'isFixed', !isFixed, true)}
                           className={`text-[9px] px-2 py-0.5 rounded border font-bold tracking-widest transition-colors ${isFixed ? 'bg-indigo-500/50 text-indigo-200 border-indigo-400' : 'bg-indigo-900/50 text-indigo-400 border-indigo-800'}`}
                         >
                           {isFixed ? '模式: 固定金額' : '模式: 比例抽成'}
                         </button>
                       </div>
                       
                       {isFixed ? (
                          <div className="flex items-center gap-2 animate-fade-in">
                             <div className="flex-1 relative">
                               <span className="absolute left-3 top-2.5 text-indigo-400 text-xs font-bold">$</span>
                               <input type="number" inputMode="decimal" className="w-full bg-black border border-indigo-500/30 p-2.5 pl-8 rounded-lg text-white outline-none text-sm focus:border-indigo-400 transition-colors font-bold" value={formData.commissions?.bonusTier?.bonusRules?.[code]?.fixedAmount || 0} onChange={e => updateCommission(code, 'fixedAmount', e.target.value, true)} placeholder="輸入達標獎金" />
                             </div>
                          </div>
                       ) : (
                          <div className="flex items-center gap-2 animate-fade-in">
                             <div className="flex-1 relative">
                               <span className="absolute left-3 top-2.5 text-gray-500 text-xs">扣 $</span>
                               <input type="number" inputMode="decimal" className="w-full bg-black border border-indigo-500/30 p-2.5 pl-10 rounded-lg text-white outline-none text-sm focus:border-red-500 transition-colors" value={formData.commissions?.bonusTier?.bonusRules?.[code]?.deduct || 0} onChange={e => updateCommission(code, 'deduct', e.target.value, true)} />
                             </div>
                             <span className="text-gray-600"><i className="fa-solid fa-xmark"></i></span>
                             <div className="flex-1 relative">
                               <input type="number" inputMode="decimal" step="0.1" className="w-full bg-black border border-indigo-500/30 p-2.5 pr-8 rounded-lg text-indigo-400 outline-none text-sm focus:border-green-500 transition-colors text-right font-black" value={formData.commissions?.bonusTier?.bonusRules?.[code]?.percent || 0} onChange={e => updateCommission(code, 'percent', e.target.value, true)} />
                               <span className="absolute right-3 top-2.5 text-green-500 text-xs font-bold">%</span>
                             </div>
                          </div>
                       )}
                    </div>
                  )})}
                </div>
              </div>
            </div>
          )}
        </div>
      </div>
    );
  };

  const visibleMenuGroups = menuGroups.map(group => {
    if (currentUserRole === 'manager') return { ...group, items: group.items.filter(item => !['staff', 'settings', 'templates', 'branches', 'tools'].includes(item.id)) };
    return group;
  }).filter(group => group.items.length > 0);

  if (authLoading) return <div className="min-h-screen flex items-center justify-center text-[#D4AF37] bg-[#080808] font-bold tracking-widest text-xl">🔒 驗證安全權限中...</div>;
  if (!currentUserRole || ['member', 'reception', 'staff'].includes(currentUserRole)) return null;

  return (
    <div className="bg-[#121212] min-h-screen text-gray-100 p-6 md:p-10 font-sans pb-24">
      <Toaster position="top-right" />
      <div className="max-w-6xl mx-auto grid grid-cols-1 lg:grid-cols-12 gap-8">
        
        <div className="lg:col-span-3 space-y-6">
          <h1 className="text-3xl font-black tracking-tighter flex flex-col gap-1 mb-8">
            <span className="bg-[#D4AF37] text-black px-3 py-1 rounded-lg w-fit text-sm tracking-widest flex items-center gap-2">
              TRUST OS <span className="bg-black/30 px-2 py-0.5 rounded text-[10px] uppercase text-white">{currentUserRole}</span>
            </span>
            CMS 管理中心
          </h1>

          {visibleMenuGroups.map((group, idx) => (
            <div key={idx} className="bg-gray-900/50 p-4 rounded-3xl border border-gray-800">
               <h3 className="text-[10px] font-bold text-gray-500 uppercase tracking-widest mb-3 ml-2">{group.title}</h3>
               <div className="space-y-1">
                 {group.items.map(tab => (
                   <button key={tab.id} onClick={() => { 
                     setActiveTab(tab.id); 
                     setEditingId(null); 
                     setFormData({...initialForm, commissionCode: 'W1'}); 
                     setIsCustomStaff(false); 
                   }} 
                     className={`w-full text-left px-4 py-3 rounded-2xl text-sm font-bold transition-all flex items-center gap-3 ${activeTab === tab.id ? 'bg-[#D4AF37] text-black shadow-lg' : 'text-gray-400 hover:bg-gray-800 hover:text-white'}`}>
                     <span className="text-lg w-6 text-center">{tab.icon}</span> {tab.label}
                   </button>
                 ))}
               </div>
            </div>
          ))}
        </div>

        <div className="lg:col-span-9">
          <div className={`bg-[#1a1a1a] p-8 rounded-[40px] border-2 ${editingId ? 'border-[#D4AF37]' : 'border-gray-800'} mb-12 shadow-2xl relative transition-all`}>
            <h2 className="text-xl font-bold mb-8 text-white flex items-center gap-2">
              {editingId ? '📝 修改項目' : activeTab === 'settings' ? '⚙️ 全局參數設定' : activeTab === 'templates' ? '💰 新增抽成模板' : activeTab === 'branches' ? '📍 新增門店' : activeTab === 'tools' ? '🛠️ 數據盤點與修復' : '✨ 新增項目'}
            </h2>

            {['staff', 'settings', 'templates', 'branches', 'tools'].includes(activeTab) && currentUserRole !== 'admin' ? (
               <div className="bg-red-500/10 border border-red-500/30 p-8 rounded-3xl text-center text-red-400 font-bold">
                 ⛔ 權限不足：僅系統管理員 (Admin) 可檢視與修改此機密設定。
               </div>
            ) : (
              activeTab === 'tools' ? (
                <div className="space-y-8">
                   {/* ===================================================== */}
                   {/* 工具 1：會員積分 (T-Point) 到期批量歸零 */}
                   {/* ===================================================== */}
                   <div className="bg-amber-900/10 border border-[#D4AF37]/30 p-6 rounded-2xl">
                      <h3 className="text-[#D4AF37] font-bold mb-2 text-lg flex items-center gap-2">
                        <i className="fa-solid fa-broom"></i> 會員積分 (T-Point) 到期批量歸零
                      </h3>
                      <p className="text-sm text-gray-400 mb-5 leading-relaxed">
                        將指定日期<strong className="text-white">之前（例如 2026年11月或之前）</strong>累積的 T-Point 全部歸零，並自動保留該日期起新增的積分。
                      </p>

                      <div className="flex flex-col sm:flex-row items-stretch sm:items-end gap-4 mb-4">
                        <div>
                          <label className="text-[10px] text-[#D4AF37] font-bold uppercase tracking-widest block mb-1.5">
                            保留積分起算日期（此日期之前的積分將歸零）
                          </label>
                          <input
                            type="date"
                            value={pointCutoffDate}
                            onChange={(e) => { setPointCutoffDate(e.target.value); setPointResetPreview([]); }}
                            className="bg-black border border-[#D4AF37]/40 p-3 rounded-xl text-white font-mono text-sm outline-none focus:border-[#D4AF37]"
                          />
                        </div>
                        <button
                          type="button"
                          onClick={scanExpiredPoints}
                          disabled={scanningPoints || executingPointReset}
                          className="bg-[#D4AF37] hover:bg-yellow-500 text-black font-black py-3 px-6 rounded-xl transition-all shadow-lg flex items-center justify-center gap-2 text-xs uppercase tracking-widest disabled:opacity-50"
                        >
                          {scanningPoints ? <><i className="fa-solid fa-spinner fa-spin"></i> 正在計算積分明細...</> : <><i className="fa-solid fa-magnifying-glass"></i> 1. 掃描並預覽受影響會員</>}
                        </button>
                      </div>

                      {pointResetPreview.length > 0 && (
                        <div className="mt-6 bg-black/50 border border-white/10 p-5 rounded-2xl animate-fade-in">
                          <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4 mb-4 pb-4 border-b border-white/10">
                            <div>
                              <p className="text-sm font-bold text-white">
                                預覽結果：共 <span className="text-[#D4AF37] font-mono text-base">{pointResetPreview.length}</span> 位會員需歸零
                              </p>
                              <p className="text-xs text-gray-400 mt-0.5">
                                預計總計清零：<span className="text-red-400 font-mono font-bold">{Math.round(pointResetPreview.reduce((s, x) => s + x.deductPts, 0)).toLocaleString()} PTS</span>
                              </p>
                            </div>
                            <button
                              type="button"
                              onClick={executePointReset}
                              disabled={executingPointReset}
                              className="bg-red-600 hover:bg-red-500 text-white font-black py-3 px-6 rounded-xl text-xs uppercase tracking-widest transition-all shadow-lg disabled:opacity-50"
                            >
                              {executingPointReset ? '正在執行批量歸零...' : '2. 確認執行批量歸零'}
                            </button>
                          </div>

                          <div className="max-h-64 overflow-y-auto space-y-2 pr-1">
                            {pointResetPreview.map(m => (
                              <div key={m.id} className="bg-[#121212] px-4 py-3 rounded-xl border border-white/5 flex flex-wrap justify-between items-center gap-2 text-xs">
                                <div>
                                  <span className="text-white font-bold">{m.name}</span>
                                  <span className="text-gray-500 font-mono ml-2">{m.phoneNumber}</span>
                                </div>
                                <div className="font-mono flex items-center gap-3">
                                  <span className="text-gray-400">現有: {m.currentPts}</span>
                                  <span className="text-red-400 font-bold">歸零: -{m.deductPts}</span>
                                  <span className="text-green-400 font-bold">保留: {m.keepPts}</span>
                                </div>
                              </div>
                            ))}
                          </div>
                        </div>
                      )}
                   </div>

                   {/* ===================================================== */}
                   {/* 工具 2：舊制套票異常客戶盤點 */}
                   {/* ===================================================== */}
                   <div className="bg-blue-900/10 border border-blue-500/30 p-6 rounded-2xl">
                      <h3 className="text-blue-400 font-bold mb-2 text-lg"><i className="fa-solid fa-radar"></i> 舊制套票異常客戶盤點</h3>
                      <p className="text-sm text-gray-400 mb-6 leading-relaxed">
                        系統升級為「雙錢包架構」後，舊客人的 $3000 套票可能會停留在現金餘額中。
                        點擊下方按鈕，系統將自動比對歷史交易紀錄與客戶錢包，找出目前套票次數為 0 但曾買過套票的客戶。
                      </p>
                      <button onClick={scanAnomalies} disabled={scanning} className="bg-blue-600 hover:bg-blue-500 text-white font-bold py-3 px-6 rounded-xl transition-all shadow-lg flex items-center gap-2">
                        {scanning ? <><i className="fa-solid fa-spinner fa-spin"></i> 正在掃描資料庫...</> : <><i className="fa-solid fa-magnifying-glass"></i> 開始盤點掃描</>}
                      </button>
                   </div>

                   {anomalyList.length > 0 && (
                     <div className="bg-black/40 border border-white/5 p-6 rounded-2xl">
                       <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 mb-6">
                         <h4 className="text-[#D4AF37] font-bold"><i className="fa-solid fa-triangle-exclamation"></i> 發現 {anomalyList.length} 筆異常紀錄</h4>
                         <div className="flex items-center gap-2">
                           <span className="text-[10px] text-gray-400 font-bold uppercase tracking-widest shrink-0">指定補發目標套票</span>
                           <select 
                             className="bg-black border border-white/10 p-2 rounded-lg text-white text-xs outline-none focus:border-[#D4AF37]"
                             value={fixPackageId}
                             onChange={(e) => setFixPackageId(e.target.value)}
                           >
                             <option value="">-- 選擇要補發的套票方案 --</option>
                             {packagesList.map(p => <option key={p.id} value={p.id}>{p.name} (定價 ${p.price})</option>)}
                           </select>
                         </div>
                       </div>

                       <div className="space-y-3">
                         {anomalyList.map(user => (
                           <div key={user.id} className="bg-[#121212] p-4 rounded-xl border border-gray-800 flex flex-col md:flex-row justify-between md:items-center gap-4 hover:border-blue-500/30 transition-colors">
                             <div>
                               <p className="text-white font-bold">{user.name || '未命名客戶'} <span className="text-xs text-gray-500 font-mono ml-2">{user.phoneNumber}</span></p>
                               <p className="text-[10px] text-gray-400 mt-1 mb-1">目前 T-Dollar 現金餘額: <span className="text-[#D4AF37] font-bold">${user.tDollarBalance || 0}</span></p>
                               {user.historyTxs && user.historyTxs.map((tx, idx) => (
                                 <p key={idx} className="text-[10px] text-blue-400 mt-1 bg-blue-900/20 w-fit px-2 py-0.5 rounded border border-blue-500/20">
                                   <i className="fa-solid fa-clock mr-1"></i>
                                   舊紀錄線索: {tx.timestamp ? new Date(tx.timestamp).toLocaleDateString('zh-HK') : '時間不詳'} (曾入金 <strong className="text-blue-300">${tx.amount}</strong>)
                                 </p>
                               ))}
                             </div>
                             <button 
                               onClick={() => handleFixAnomaly(user)}
                               className="bg-purple-600/20 text-purple-400 border border-purple-500/30 hover:bg-purple-600 hover:text-white px-4 py-2 rounded-lg text-xs font-bold transition-all shrink-0"
                             >
                               一鍵修復 (扣現補票)
                             </button>
                           </div>
                         ))}
                       </div>
                     </div>
                   )}
                </div>
              ) : (
                <form onSubmit={handleSave} className="grid grid-cols-1 md:grid-cols-2 gap-8">
                  
                  {activeTab === 'branches' && (
                    <>
                      <div className="space-y-2 col-span-2">
                        <label className="text-sm font-bold text-[#D4AF37] uppercase tracking-widest">門店名稱</label>
                        <input type="text" className="w-full bg-gray-900 p-4 rounded-xl text-white outline-none focus:border-[#D4AF37]" value={formData.name} onChange={e => setFormData({...formData, name: e.target.value})} required placeholder="如：大埔店、樂富店" />
                      </div>
                      <div className="col-span-2 flex items-center gap-3 bg-gray-900 p-4 rounded-xl border border-white/5">
                        <input
                          type="checkbox"
                          id="enableCrossBranch"
                          className="w-5 h-5 accent-[#D4AF37]"
                          checked={formData.enableCrossBranch !== false}
                          onChange={e => setFormData({...formData, enableCrossBranch: e.target.checked})}
                        />
                        <div className="flex flex-col">
                          <label htmlFor="enableCrossBranch" className="text-sm font-bold text-blue-400 cursor-pointer tracking-widest">
                            參與跨店資金結算 (Cross-Branch Settlement)
                          </label>
                          <span className="text-[10px] text-gray-500">
                            開啟後，此門店將自動加入全線跨店資金結算池，所有分店報表會自動列出雙向對帳明細。
                          </span>
                        </div>
                      </div>
                    </>
                  )}

                  {activeTab === 'templates' && (
                    <>
                      <div className="col-span-2 bg-[#D4AF37]/10 border border-[#D4AF37]/30 p-6 rounded-2xl flex flex-col md:flex-row justify-between items-center gap-4 mb-4">
                        <div>
                          <h4 className="text-[#D4AF37] font-bold text-sm mb-1"><i className="fa-solid fa-wand-magic-sparkles"></i> 快速初始化模板庫</h4>
                          <p className="text-xs text-gray-400">點擊右側按鈕，系統將自動覆蓋更新預設拆帳公式。</p>
                        </div>
                        <button type="button" onClick={initDefaultTemplates} className="shrink-0 bg-[#D4AF37] text-black px-6 py-3 rounded-xl font-black text-xs uppercase tracking-widest hover:scale-105 transition shadow-lg">
                          強制更新預設模板
                        </button>
                      </div>
                      <div className="space-y-2 col-span-2">
                        <label className="text-sm font-bold text-[#D4AF37] uppercase tracking-widest">自訂抽成模板名稱</label>
                        <input type="text" className="w-full bg-gray-900 p-4 rounded-xl text-white outline-none focus:border-[#D4AF37]" value={formData.name} onChange={e => setFormData({...formData, name: e.target.value})} required placeholder="如：A 級師傅、G 級大師、設計助理..." />
                      </div>
                      {renderMatrixEditor()}
                    </>
                  )}

                  {activeTab === 'settings' && (
                    <>
                      <div className="space-y-2">
                        <label className="text-sm font-bold text-[#D4AF37] uppercase tracking-widest">T-Dollar 與 積分有效期限 (天數)</label>
                        <input type="number" inputMode="decimal" className="w-full bg-black border border-[#D4AF37]/50 p-4 rounded-xl text-white focus:border-[#D4AF37] outline-none text-xl font-black" value={formData.validityDays} onChange={e => setFormData({...formData, validityDays: e.target.value})} required />
                      </div>

                      <div className="space-y-2">
                        <label className="text-sm font-bold text-[#D4AF37] uppercase tracking-widest">T-Point 賺取比例 (每消費/儲值多少 HKD = 1 分)</label>
                        <div className="relative">
                          <span className="absolute left-4 top-4 text-gray-400 font-bold text-lg">$</span>
                          <input type="number" min="1" inputMode="decimal" className="w-full bg-black border border-[#D4AF37]/50 p-4 pl-10 pr-24 rounded-xl text-white focus:border-[#D4AF37] outline-none text-xl font-black" value={formData.dollarsPerPoint} onChange={e => setFormData({...formData, dollarsPerPoint: e.target.value})} required />
                          <span className="absolute right-4 top-4 text-[#D4AF37] font-bold text-sm">= 1 分</span>
                        </div>
                        <p className="text-[10px] text-gray-500">預設為 100（即 $100 = 1 T-Point，無條件捨去取整數）</p>
                      </div>
                      
                      <div className="col-span-2 pt-6 border-t border-gray-800">
                        <h3 className="text-sm font-bold text-[#D4AF37] mb-2"><i className="fa-solid fa-tags"></i> 自訂系統拆帳標籤庫 (動態擴充)</h3>
                        <p className="text-xs text-gray-400 mb-4">您可以隨時新增或修改標籤，供服務定價與拆帳矩陣使用。</p>
                        
                        <div className="flex flex-wrap gap-2 mb-6 bg-blue-900/20 p-4 rounded-xl border border-blue-800/50 items-end">
                           <div className="flex-1">
                             <label className="text-[10px] text-blue-400 uppercase font-bold">新標籤代碼 (如 SCALP_PROD)</label>
                             <input type="text" value={newLabelCode} onChange={e => setNewLabelCode(e.target.value)} className="w-full bg-black border border-blue-500/30 p-2 rounded-lg text-white text-sm outline-none focus:border-blue-500 uppercase font-mono" placeholder="限英文與底線"/>
                           </div>
                           <div className="flex-[2]">
                             <label className="text-[10px] text-blue-400 uppercase font-bold">顯示名稱</label>
                             <input type="text" value={newLabelName} onChange={e => setNewLabelName(e.target.value)} className="w-full bg-black border border-blue-500/30 p-2 rounded-lg text-white text-sm outline-none focus:border-blue-500" placeholder="例如：頭皮專用產品"/>
                           </div>
                           <button type="button" onClick={handleAddLabel} className="bg-blue-600 text-white px-4 py-2 rounded-lg text-sm font-bold hover:bg-blue-500 transition-colors shadow-lg">
                             + 新增標籤
                           </button>
                        </div>

                        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
                          {getSortedCodes(formData.commissionLabels || globalLabels).map(code => (
                            <div key={code} className="space-y-1 bg-black p-3 rounded-xl border border-white/5 relative group">
                              <label className="text-[10px] font-bold text-gray-500 uppercase">{code} 標籤名稱</label>
                              <input 
                                type="text" 
                                className="w-full bg-transparent border-b border-white/10 p-1 text-white outline-none text-sm focus:border-[#D4AF37] transition-colors" 
                                value={formData.commissionLabels?.[code] !== undefined ? formData.commissionLabels[code] : (defaultLabels[code] || '')} 
                                onChange={e => setFormData({...formData, commissionLabels: {...formData.commissionLabels, [code]: e.target.value}})} 
                              />
                              {!Object.keys(defaultLabels).includes(code) && (
                                <button 
                                  type="button" 
                                  onClick={() => handleRemoveLabel(code)}
                                  className="absolute top-2 right-2 text-gray-600 hover:text-red-500 opacity-0 group-hover:opacity-100 transition-opacity"
                                  title="刪除此自訂標籤"
                                >
                                  <i className="fa-solid fa-trash"></i>
                                </button>
                              )}
                            </div>
                          ))}
                        </div>
                      </div>
                    </>
                  )}

                  {activeTab === 'services' && (
                    <>
                      <div className="space-y-2"><label className="text-sm font-bold text-gray-400 uppercase tracking-widest">服務名稱</label><input type="text" className="w-full bg-gray-900 p-4 rounded-xl text-white outline-none focus:border-[#D4AF37]" value={formData.name} onChange={e => setFormData({...formData, name: e.target.value})} required /></div>
                      <div className="space-y-2"><label className="text-sm font-bold text-gray-400 uppercase tracking-widest">金額 (HKD)</label><input type="number" inputMode="decimal" className="w-full bg-gray-900 p-4 rounded-xl text-white outline-none focus:border-[#D4AF37]" value={formData.price} onChange={e => setFormData({...formData, price: e.target.value})} required /></div>
                      
                      <div className="space-y-2 col-span-2">
                        <label className="text-sm font-bold text-green-400 uppercase tracking-widest">排序權重 (數字越大越靠前)</label>
                        <input type="number" inputMode="decimal" className="w-full bg-black border border-green-500/50 p-4 rounded-xl text-white outline-none focus:border-green-400 font-bold" value={formData.sortWeight} onChange={e => setFormData({...formData, sortWeight: e.target.value})} placeholder="預設為 0" />
                      </div>

                      <div className="space-y-2">
                        <label className="text-sm font-bold text-blue-400 uppercase tracking-widest">所屬分店綁定</label>
                        <select className="w-full bg-black border border-blue-500/50 p-4 rounded-xl text-white outline-none font-bold focus:border-blue-400" value={formData.branch} onChange={e => setFormData({...formData, branch: e.target.value})} required>
                          <option value="">-- 請選擇門店 --</option><option value="ALL">🌐 全線通用 (所有門店)</option>{branchesList.map(b => <option key={b.id} value={b.name}>{b.name}</option>)}
                        </select>
                      </div>
                      <div className="space-y-2">
                        <label className="text-sm font-bold text-gray-400 uppercase tracking-widest">選擇分類</label>
                        <select className="w-full bg-gray-900 p-4 rounded-xl text-white outline-none focus:border-[#D4AF37]" value={formData.category} onChange={e => setFormData({...formData, category: e.target.value})}>
                          {categories.map(c => <option key={c.id} value={c.name}>{c.name}</option>)}
                        </select>
                      </div>
                      
                      <div className="space-y-2 col-span-2">
                        <label className="text-sm font-bold text-purple-400 uppercase tracking-widest">綁定拆帳類別 (給系統結算用)</label>
                        <select className="w-full bg-black border border-purple-500/50 p-4 rounded-xl text-white outline-none focus:border-purple-400" value={formData.commissionCode} onChange={e => setFormData({...formData, commissionCode: e.target.value})}>
                          {getSortedCodes(globalLabels).map(c => <option key={c} value={c}>{globalLabels[c] ? `${c} - ${globalLabels[c]}` : c}</option>)}
                        </select>
                      </div>
                    </>
                  )}

                  {activeTab === 'packages' && (
                    <>
                      <div className="space-y-2 col-span-2"><label className="text-sm font-bold text-[#D4AF37] uppercase tracking-widest">套票/次數券名稱</label><input type="text" className="w-full bg-gray-900 p-4 rounded-xl text-white outline-none focus:border-[#D4AF37]" value={formData.name} onChange={e => setFormData({...formData, name: e.target.value})} required placeholder="如：VIP Scalp 3000 (買30送3)" /></div>
                      <div className="space-y-2"><label className="text-sm font-bold text-gray-400 uppercase tracking-widest">套票總售價 (HKD)</label><input type="number" inputMode="decimal" className="w-full bg-gray-900 p-4 rounded-xl text-white outline-none focus:border-[#D4AF37]" value={formData.price} onChange={e => setFormData({...formData, price: e.target.value})} required placeholder="免費贈送用請填 0" /></div>
                      <div className="space-y-2"><label className="text-sm font-bold text-gray-400 uppercase tracking-widest">內含總格數 (次數)</label><input type="number" inputMode="decimal" className="w-full bg-gray-900 p-4 rounded-xl text-white outline-none focus:border-[#D4AF37]" value={formData.quantity} onChange={e => setFormData({...formData, quantity: e.target.value})} required placeholder="如：33" /></div>
                      
                      <div className="space-y-2 col-span-2">
                        <label className="text-sm font-bold text-green-400 uppercase tracking-widest">排序權重 (數字越大越靠前)</label>
                        <input type="number" inputMode="decimal" className="w-full bg-black border border-green-500/50 p-4 rounded-xl text-white outline-none focus:border-green-400 font-bold" value={formData.sortWeight} onChange={e => setFormData({...formData, sortWeight: e.target.value})} placeholder="預設為 0" />
                      </div>

                      <div className="space-y-2">
                        <label className="text-sm font-bold text-blue-400 uppercase tracking-widest">所屬分店綁定</label>
                        <select className="w-full bg-black border border-blue-500/50 p-4 rounded-xl text-white outline-none font-bold focus:border-blue-400" value={formData.branch} onChange={e => setFormData({...formData, branch: e.target.value})} required>
                          <option value="">-- 請選擇門店 --</option><option value="ALL">🌐 全線通用 (所有門店)</option>{branchesList.map(b => <option key={b.id} value={b.name}>{b.name}</option>)}
                        </select>
                      </div>
                      <div className="space-y-2">
                        <label className="text-sm font-bold text-gray-400 uppercase tracking-widest">選擇分類</label>
                        <select className="w-full bg-gray-900 p-4 rounded-xl text-white outline-none focus:border-[#D4AF37]" value={formData.category} onChange={e => setFormData({...formData, category: e.target.value})}>
                          <option value="">-- 選擇分類 (選填) --</option>
                          {categories.map(c => <option key={c.id} value={c.name}>{c.name}</option>)}
                        </select>
                      </div>
                      
                      <div className="space-y-2 col-span-2">
                        <label className="text-sm font-bold text-purple-400 uppercase tracking-widest">綁定拆帳類別 (支援 Color Plan 等所有標籤)</label>
                        <select className="w-full bg-black border border-purple-500/50 p-4 rounded-xl text-white outline-none focus:border-purple-400" value={formData.commissionCode} onChange={e => setFormData({...formData, commissionCode: e.target.value})}>
                          {getSortedCodes(globalLabels).map(c => <option key={c} value={c}>{globalLabels[c] ? `${c} - ${globalLabels[c]}` : c}</option>)}
                        </select>
                      </div>
                    </>
                  )}

                  {activeTab === 'staff' && (
                    <>
                      <div className="space-y-2">
                        <label className="text-sm font-bold text-[#D4AF37] uppercase tracking-widest">髮型師姓名</label>
                        {!isCustomStaff ? (
                          <select className="w-full bg-gray-900 p-4 rounded-xl text-white outline-none focus:border-[#D4AF37]" value={registeredStaff.includes(formData.name) ? formData.name : (formData.name ? 'CUSTOM' : '')} onChange={e => { if (e.target.value === 'CUSTOM') { setIsCustomStaff(true); setFormData({...formData, name: ''}); } else { setFormData({...formData, name: e.target.value}); } }} required>
                            <option value="">-- 請選擇已註冊員工 --</option>{registeredStaff.map(name => <option key={name} value={name}>{name}</option>)}<option value="CUSTOM">➕ 手動輸入 (無帳號的自由業)</option>
                          </select>
                        ) : (
                          <div className="flex gap-2">
                            <input type="text" className="flex-1 bg-gray-900 p-4 rounded-xl text-white outline-none focus:border-[#D4AF37]" value={formData.name} onChange={e => setFormData({...formData, name: e.target.value})} required placeholder="輸入自訂姓名..." />
                            <button type="button" onClick={() => { setIsCustomStaff(false); setFormData({...formData, name: ''}); }} className="px-6 bg-gray-800 text-gray-400 rounded-xl hover:text-white hover:bg-gray-700 transition-colors font-bold text-sm">返回選單</button>
                          </div>
                        )}
                      </div>
                      <div className="space-y-2">
                        <label className="text-sm font-bold text-gray-400 uppercase tracking-widest">聯絡電話 (Phone)</label>
                        <input type="tel" className="w-full bg-gray-900 p-4 rounded-xl text-white outline-none focus:border-[#D4AF37]" value={formData.phoneNumber} onChange={e => setFormData({...formData, phoneNumber: e.target.value})} required placeholder="如: +85298765432" />
                      </div>
                      <div className="space-y-2">
                        <label className="text-sm font-bold text-blue-400 uppercase tracking-widest">所屬分店綁定</label>
                        <select className="w-full bg-black border border-blue-500/50 p-4 rounded-xl text-white outline-none font-bold focus:border-blue-400" value={formData.branch} onChange={e => setFormData({...formData, branch: e.target.value})} required>
                          <option value="">-- 請選擇門店 --</option><option value="ALL">🌐 全線通用 (跨店支援)</option>{branchesList.map(b => <option key={b.id} value={b.name}>{b.name}</option>)}
                        </select>
                      </div>

                      <div className="space-y-2 col-span-2 flex items-center gap-3 bg-gray-900 p-4 rounded-xl border border-white/5">
                        <input type="checkbox" id="isAssistant" className="w-5 h-5 accent-[#D4AF37]" checked={formData.isAssistant} onChange={e => setFormData({...formData, isAssistant: e.target.checked})} />
                        <div className="flex flex-col">
                          <label htmlFor="isAssistant" className="text-sm font-bold text-yellow-500 cursor-pointer tracking-widest">標記為專職助手 (Assistant Tag)</label>
                          <span className="text-[10px] text-gray-500">勾選後，該員工在 POS 收銀台的「選擇助手」名單中會自動置頂分類。</span>
                        </div>
                      </div>

                      <div className="space-y-2 col-span-2">
                        <label className="text-sm font-bold text-purple-400 uppercase tracking-widest">📥 載入預設抽成模板 (載入後可微調)</label>
                        <select className="w-full bg-black border border-purple-500/50 p-4 rounded-xl text-white outline-none font-bold focus:border-purple-400" value={formData.templateId} onChange={e => applyTemplate(e.target.value)}>
                          <option value="">-- 保持原數值或自訂比例 --</option>{templatesList.map(t => <option key={t.id} value={t.id}>{t.name}</option>)}
                        </select>
                        {formData.templateName && <p className="text-xs text-green-400 mt-2 bg-green-500/10 p-2 rounded-lg border border-green-500/20">✅ <strong>目前已載入：{formData.templateName} 數值</strong> <br/>(確認無誤後，請務必點擊最下方「儲存」按鈕！)</p>}
                      </div>
                      {renderMatrixEditor()}
                    </>
                  )}

                  {activeTab === 'categories' && (
                    <>
                      <div className="space-y-2 col-span-2">
                        <label className="text-sm font-bold text-gray-400 uppercase tracking-widest">新分類名稱</label>
                        <input type="text" className="w-full bg-gray-900 p-4 rounded-xl text-white outline-none focus:border-[#D4AF37]" value={formData.name} onChange={e => setFormData({...formData, name: e.target.value})} required />
                      </div>
                      <div className="space-y-2 col-span-2">
                        <label className="text-sm font-bold text-green-400 uppercase tracking-widest">排序權重 (數字越大越靠左)</label>
                        <input type="number" inputMode="decimal" className="w-full bg-black border border-green-500/50 p-4 rounded-xl text-white outline-none focus:border-green-400 font-bold" value={formData.sortWeight} onChange={e => setFormData({...formData, sortWeight: e.target.value})} placeholder="預設為 0" />
                      </div>
                    </>
                  )}

                  {activeTab === 'promos' && (
                    <><div className="space-y-2 col-span-2"><label className="text-sm font-bold text-gray-400 uppercase tracking-widest mb-2 block">優惠標題</label><div className="flex flex-wrap gap-2 mb-3 bg-black/40 p-3 rounded-xl border border-gray-800"><span className="text-xs text-gray-500 w-full mb-1">快速插入 Emoji:</span>{promoEmojiList.map(e => (<button key={e} type="button" onClick={() => addPromoEmoji(e)} className="text-2xl hover:scale-125 transition active:scale-90">{e}</button>))}</div><input type="text" className="w-full bg-gray-900 p-4 rounded-xl border border-gray-700 text-white focus:border-[#D4AF37] outline-none" value={formData.title} onChange={e => setFormData({...formData, title: e.target.value})} required /></div><div className="space-y-2 col-span-2 md:col-span-1"><label className="text-sm font-bold text-gray-400 uppercase tracking-widest">有效日期至</label><input type="date" className="w-full bg-gray-900 p-4 rounded-xl border border-gray-700 text-white focus:border-[#D4AF37] outline-none" value={formData.expiry} onChange={e => setFormData({...formData, expiry: e.target.value})} required /></div><div className="space-y-2 col-span-2"><label className="text-sm font-bold text-gray-400 uppercase tracking-widest">詳細內容</label><textarea className="w-full bg-gray-900 p-4 rounded-xl border border-gray-700 text-white h-32 focus:border-[#D4AF37] outline-none" value={formData.content} onChange={e => setFormData({...formData, content: e.target.value})} required /></div></>
                  )}
                  
                  {activeTab === 'rewards' && (
                    <div className="col-span-2 grid grid-cols-1 md:grid-cols-2 gap-6">
                      <div className="space-y-2">
                        <label className="text-[10px] text-gray-400 font-bold uppercase tracking-widest ml-1">禮品名稱</label>
                        <input type="text" className="w-full bg-black border border-white/10 p-4 rounded-2xl text-white outline-none focus:border-[#D4AF37]" value={formData.name} onChange={e => setFormData({...formData, name: e.target.value})} required placeholder="例如: 洗髮水" />
                      </div>
                      
                      <div className="space-y-2">
                        <label className="text-[10px] text-gray-400 font-bold uppercase tracking-widest ml-1">所需積分 (Points)</label>
                        <input type="number" inputMode="decimal" className="w-full bg-black border border-white/10 p-4 rounded-2xl text-white outline-none focus:border-[#D4AF37]" value={formData.points} onChange={e => setFormData({...formData, points: e.target.value})} required placeholder="例如: 3000" />
                      </div>
                      
                      <div className="space-y-2 col-span-1 md:col-span-2">
                        <label className="text-[10px] text-gray-400 font-bold uppercase tracking-widest ml-1 block mb-1">圖標 (Emoji)</label>
                        <div className="flex flex-wrap gap-2 mb-3 bg-black/40 p-3 rounded-xl border border-gray-800">
                          {salonEmojiList.map(e => <button key={e} type="button" onClick={() => setFormData({...formData, icon: e})} className="text-2xl hover:scale-125 transition active:scale-90">{e}</button>)}
                        </div>
                        <input type="text" className="w-full bg-black border border-white/10 p-4 rounded-2xl text-white focus:border-[#D4AF37] outline-none" value={formData.icon} onChange={e => setFormData({...formData, icon: e.target.value})} required placeholder="可點擊上方選擇或手動輸入" />
                      </div>
                      
                      <div className="space-y-2 col-span-1 md:col-span-2">
                        <label className="text-[10px] text-gray-400 font-bold uppercase tracking-widest ml-1 block mb-1">標籤 (Tag - 選填)</label>
                        <input type="text" className="w-full bg-black border border-white/10 p-4 rounded-2xl text-white focus:border-[#D4AF37] outline-none" value={formData.tag} onChange={e => setFormData({...formData, tag: e.target.value})} placeholder="例如: 推薦, 限定" />
                      </div>
                    </div>
                  )}

                  {activeTab === 'tiers' && (
                    <>
                      <div className="space-y-2 col-span-2"><label className="text-sm font-bold text-[#D4AF37] uppercase tracking-widest">等級名稱</label><input type="text" className="w-full bg-gray-900 p-4 rounded-xl text-white outline-none focus:border-[#D4AF37]" value={formData.name} onChange={e => setFormData({...formData, name: e.target.value})} required /></div>
                      <div className="space-y-2"><label className="text-sm font-bold text-gray-400 uppercase tracking-widest">累積充值門檻 (HKD)</label><input type="number" inputMode="decimal" className="w-full bg-gray-900 p-4 rounded-xl text-white outline-none focus:border-[#D4AF37]" value={formData.threshold} onChange={e => setFormData({...formData, threshold: e.target.value})} required /></div>
                      <div className="space-y-2"><label className="text-sm font-bold text-gray-400 uppercase tracking-widest">全單折扣 (例: 0.8 = 8折)</label><input type="number" inputMode="decimal" step="0.01" max="1" min="0" className="w-full bg-gray-900 p-4 rounded-xl text-white outline-none focus:border-[#D4AF37]" value={formData.discount} onChange={e => setFormData({...formData, discount: e.target.value})} required /></div>
                      <div className="space-y-2 pt-4 border-t border-gray-800 col-span-2"><p className="text-xs font-bold text-purple-400"><i className="fa-solid fa-gift"></i> 達成此門檻的「升級自動派發獎勵」</p></div>
                      <div className="space-y-2"><label className="text-sm font-bold text-gray-400 uppercase tracking-widest">1. 額外贈送積分</label><input type="number" inputMode="decimal" className="w-full bg-black border border-purple-500/30 p-4 rounded-xl text-white focus:border-purple-400 outline-none" value={formData.upgradeBonus} onChange={e => setFormData({...formData, upgradeBonus: e.target.value})} placeholder="如不贈送請填 0" /></div>
                      <div className="space-y-2"><label className="text-sm font-bold text-gray-400 uppercase tracking-widest">2. 自動派發套票/實體券</label><select className="w-full bg-black border border-purple-500/30 p-4 rounded-xl text-white focus:border-purple-400 outline-none" value={formData.giftPackageName} onChange={e => setFormData({...formData, giftPackageName: e.target.value})}><option value="">無贈送套票</option>{packagesList.map(p => <option key={p.id} value={p.name}>{p.name} (含 {p.quantity} 格)</option>)}</select></div>
                    </>
                  )}

                  <div className="flex gap-4 col-span-2 mt-4">
                    <button type="submit" className="flex-1 bg-white text-black font-black py-4 rounded-2xl hover:bg-[#D4AF37] transition-all shadow-xl active:scale-95 tracking-widest">
                      {activeTab === 'settings' ? '💾 儲存全局設定' : editingId ? '💾 儲存修改內容' : '➕ 確認新增資料'}
                    </button>
                    {editingId && (
                      <button type="button" onClick={() => {setEditingId(null); setFormData({...initialForm, commissionCode: 'W1'}); setIsCustomStaff(false);}} className="px-8 bg-gray-800 text-white font-bold rounded-2xl tracking-widest">取消</button>
                    )}
                  </div>
                </form>
              )
            )}
          </div>

          {activeTab !== 'settings' && activeTab !== 'tools' && (!['staff', 'templates', 'branches'].includes(activeTab) || currentUserRole === 'admin') && (
            <div className="space-y-4">
              <h3 className="text-sm font-black text-gray-500 uppercase tracking-widest px-2 mb-4">現有紀錄資料表</h3>
              
              {(() => {
                if (list.length === 0 && !loading) {
                  return <div className="text-center py-20 text-gray-600 font-bold border border-dashed border-gray-800 rounded-3xl">此分類目前沒有資料</div>;
                }

                const groupedList = list.reduce((acc, item) => {
                  let key = '全部項目';
                  if (['services', 'packages'].includes(activeTab)) key = item.category || '未分類 (Uncategorized)';
                  else if (activeTab === 'staff') key = item.branch === 'ALL' ? '🌐 全線通用 (跨店)' : (item.branch || '未綁定門店');
                  else if (activeTab === 'templates') key = '抽成模板列表';
                  else if (activeTab === 'branches') key = '門店列表';
                  else if (activeTab === 'tiers') key = '會員等級列表';
                  else key = '項目列表';

                  if (!acc[key]) acc[key] = [];
                  acc[key].push(item);
                  return acc;
                }, {});

                return Object.entries(groupedList).map(([groupName, items]) => (
                  <div key={groupName} className="mb-6">
                    {groupName !== '項目列表' && groupName !== '全部項目' && (
                      <div 
                        onClick={() => toggleGroup(groupName)}
                        className="flex justify-between items-center bg-[#1a1a1a] p-4 rounded-2xl cursor-pointer border border-gray-800 hover:border-[#D4AF37]/50 transition-colors mb-3 group"
                      >
                        <h4 className="font-bold text-white flex items-center gap-2">
                          <i className="fa-solid fa-folder-open text-[#D4AF37]"></i> {groupName}
                          <span className="text-[10px] bg-white/10 text-gray-400 px-2 py-0.5 rounded-full">{items.length} 項</span>
                        </h4>
                        <i className={`fa-solid fa-chevron-${expandedGroups[groupName] === true ? 'up' : 'down'} text-gray-500 group-hover:text-[#D4AF37] transition-colors`}></i>
                      </div>
                    )}
                    
                    {(groupName === '項目列表' || groupName === '全部項目' || expandedGroups[groupName] === true) && (
                      <div className={`space-y-3 ${groupName !== '項目列表' && groupName !== '全部項目' ? 'pl-2 md:pl-6 border-l-2 border-gray-800 ml-2' : ''}`}>
                        {items.map(item => (
                          <div key={item.id} className="bg-gray-900/60 p-5 rounded-2xl border border-gray-800 flex flex-col md:flex-row justify-between items-start md:items-center gap-4 transition hover:bg-gray-900">
                            <div className="flex items-center gap-4 w-full md:w-auto">
                              <div className="w-10 h-10 rounded-xl bg-[#D4AF37]/10 flex items-center justify-center text-xl shrink-0">
                                  {activeTab === 'packages' ? '🎫' : activeTab === 'services' ? '💆' : activeTab === 'staff' ? '✂️' : activeTab === 'templates' ? '💰' : activeTab === 'branches' ? '📍' : activeTab === 'categories' ? '🏷️' : activeTab === 'promos' ? '📢' : activeTab === 'tiers' ? '👑' : (item.icon || '🎁')}
                              </div>
                              <div className="flex-1">
                                <div className="flex items-center gap-2 flex-wrap">
                                  <span className="font-bold text-lg text-white">{item.name || item.title}</span>
                                  {activeTab === 'branches' && (
                                    <span className={`text-[9px] px-1.5 py-0.5 rounded border font-bold uppercase tracking-tighter ${item.enableCrossBranch !== false ? 'bg-blue-500/20 text-blue-400 border-blue-500/30' : 'bg-gray-700/40 text-gray-400 border-gray-600'}`}>
                                      {item.enableCrossBranch !== false ? '🔄 參與跨店結算' : '🚫 不參與跨店結算'}
                                    </span>
                                  )}
                                  {['services', 'packages'].includes(activeTab) && item.commissionCode && (
                                    <span className="text-[9px] bg-purple-500/20 text-purple-400 px-1.5 py-0.5 rounded border border-purple-500/30 font-bold uppercase tracking-tighter">
                                      {item.commissionCode} 類
                                    </span>
                                  )}
                                  {activeTab === 'staff' && (
                                    <span className={`text-[9px] px-1.5 py-0.5 rounded border font-bold uppercase tracking-tighter ${item.templateName || item.templateId ? 'bg-green-500/20 text-green-400 border-green-500/30' : 'bg-gray-500/20 text-gray-400 border-gray-500/30'}`}>
                                      {item.templateName ? `📄 ${item.templateName}` : item.templateId ? '📄 已套用模板' : '⚙️ 自訂比例'}
                                    </span>
                                  )}
                                  {['staff', 'services', 'packages'].includes(activeTab) && item.branch && (
                                    <span className={`text-[9px] px-1.5 py-0.5 rounded border font-bold uppercase tracking-tighter ${item.branch === 'ALL' ? 'bg-blue-500/20 text-blue-400 border-blue-500/30' : 'bg-red-500/20 text-red-400 border-red-500/30'}`}>
                                      {item.branch === 'ALL' ? '🌐 跨店通用' : `📍 ${item.branch}`}
                                    </span>
                                  )}
                                  {['services', 'packages', 'categories'].includes(activeTab) && (
                                    <span className="text-[9px] bg-green-500/20 text-green-400 px-1.5 py-0.5 rounded border border-green-500/30 font-bold tracking-tighter">
                                      ⭐ 權重: {item.sortWeight || 0}
                                    </span>
                                  )}
                                  {activeTab === 'staff' && item.phoneNumber && (
                                    <span className="text-[9px] bg-gray-800 text-gray-400 px-1.5 py-0.5 rounded border border-gray-700 font-mono tracking-widest">
                                      📞 {item.phoneNumber}
                                    </span>
                                  )}
                                  {activeTab === 'staff' && item.isAssistant && (
                                    <span className="text-[9px] bg-yellow-500/20 text-yellow-400 px-1.5 py-0.5 rounded border border-yellow-500/30 font-bold uppercase tracking-tighter">
                                      🙋‍♂️ 專職助手
                                    </span>
                                  )}
                                </div>
                                
                                <div className="flex flex-wrap gap-3 mt-1.5 text-xs items-center">
                                  {activeTab === 'packages' && <><span className="text-gray-400 font-mono font-bold">${item.price}</span><span className="text-[#D4AF37] font-bold bg-[#D4AF37]/10 px-1.5 py-0.5 rounded border border-[#D4AF37]/30">內含 {item.quantity} 格</span></>}
                                  {activeTab === 'services' && <span className="text-gray-400 font-mono font-bold">${item.price}</span>}
                                  {activeTab === 'branches' && <span className="text-gray-500 italic">連鎖門店資料</span>}
                                  {activeTab === 'templates' && <span className="text-gray-500 italic">包含系統公式矩陣</span>}
                                  {activeTab === 'tiers' && (
                                    <>
                                      <span className="text-[#D4AF37] font-mono font-bold">門檻: ${item.threshold}</span>
                                      <span className="text-green-400 font-bold">折扣: {Number(item.discount) * 10} 折</span>
                                      {item.upgradeBonus > 0 && <span className="text-purple-400 font-bold bg-purple-500/20 px-1.5 py-0.5 rounded border border-purple-500/30">🎁 送 {item.upgradeBonus} 分</span>}
                                      {item.giftPackageName && <span className="text-pink-400 font-bold bg-pink-500/20 px-1.5 py-0.5 rounded border border-pink-500/30">🎫 送套票: {item.giftPackageName}</span>}
                                    </>
                                  )}
                                </div>
                              </div>
                            </div>

                            <div className="flex items-center gap-2 w-full md:w-auto mt-2 md:mt-0">
                              <button onClick={() => startEdit(item)} className="flex-1 md:flex-none px-4 py-2 bg-blue-900/30 text-blue-400 border border-blue-800/50 rounded-lg hover:bg-blue-600 hover:text-white transition text-xs font-bold">修改</button>
                              <button onClick={() => handleDelete(item.id)} className="flex-1 md:flex-none px-4 py-2 bg-red-900/30 text-red-400 border border-red-800/50 rounded-lg hover:bg-red-600 hover:text-white transition text-xs font-bold">刪除</button>
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                ));
              })()}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
